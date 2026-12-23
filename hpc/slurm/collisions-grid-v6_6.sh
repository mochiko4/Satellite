#!/bin/bash

#SBATCH --job-name=oure_v66
#SBATCH --account=tutor
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --mem=1G
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/grid_v66_%j.out
#SBATCH --error=hpc/results/grid_v66_%j.err

set -eo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

# Configure the allocated CPU resources.
export OMP_NUM_THREADS=4
export OMP_THREAD_LIMIT=4
export OMP_DYNAMIC=FALSE
export OMP_PROC_BIND=FALSE
export OMP_WAIT_POLICY=PASSIVE

unset OURE_PROFILE
unset OURE_NVTX
unset OURE_FORCE_BINARY_SEARCH

TARGET="./hpc/build/collision_grid_gpu_v6_6"

MODE="${1:-test}"
N="${2:-10000}"
THRESHOLD="${3:-50}"

RESULT_DIR="hpc/results"

mkdir -p "$RESULT_DIR"

if [[ ! -x "$TARGET" ]]; then
    echo "Missing executable: $TARGET" >&2
    exit 1
fi

echo "===== EXECUTION ENVIRONMENT ====="

echo "Job ID: $SLURM_JOB_ID"
echo "Node: $(hostname)"
echo "Allocated CPUs: $SLURM_CPUS_PER_TASK"
echo "Execution mode: $MODE"

nvidia-smi

case "$MODE" in

    test)

        echo "===== DIRECT LOOKUP TESTS ====="

        srun --cpu-bind=cores "$TARGET" --self-test

        echo "===== BINARY LOOKUP TESTS ====="

        OURE_FORCE_BINARY_SEARCH=1 \
        srun --cpu-bind=cores "$TARGET" --self-test

        ;;

    benchmark)

        LOG="$RESULT_DIR/hybrid_v66_${SLURM_JOB_ID}.log"

        CSV="$RESULT_DIR/hybrid_v66_${SLURM_JOB_ID}.csv"

        echo "===== HYBRID BENCHMARK ====="

        echo "Satellites: $N"
        echo "Threshold: $THRESHOLD km"

        srun --cpu-bind=cores \
            "$TARGET" "$N" "$THRESHOLD" | tee "$LOG"

        echo "satellites,cpu_percent,gpu_percent,time_ms,speedup_cpu,speedup_gpu" > "$CSV"

        awk -F, '$1 == "HYBRID_CSV" {
            print $2 "," $3 "," $4 "," $5 "," $6 "," $7
        }' "$LOG" >> "$CSV"

        echo "Benchmark CSV: $CSV"

        ;;

    *)

        echo "Invalid execution mode: $MODE" >&2
        exit 1

        ;;

esac

echo "===== V6.6 EXECUTION COMPLETED ====="
