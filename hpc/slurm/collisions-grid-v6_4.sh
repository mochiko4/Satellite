#!/bin/bash
#SBATCH --job-name=oure_v64
#SBATCH --account=tutor
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/grid_v64_%j.out
#SBATCH --error=hpc/results/grid_v64_%j.err

# Fail on command errors, undefined variables and pipeline failures.
set -euo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

# Isolate benchmark modes from inherited environment settings.
unset OURE_PROFILE
unset OURE_FORCE_BINARY_SEARCH

BASELINE="./hpc/build/collision_grid_gpu_v6_3"
TARGET="./hpc/build/collision_grid_gpu_v6_4"

RESULT_DIR="hpc/results"
PROFILE_LOG="$RESULT_DIR/profile_v64_${SLURM_JOB_ID}.log"
PROFILE_CSV="$RESULT_DIR/profile_v64_${SLURM_JOB_ID}.csv"

mkdir -p "$RESULT_DIR"

# Verify required executables before starting GPU workloads.
for executable in "$BASELINE" "$TARGET"; do
    if [[ ! -x "$executable" ]]; then
        echo "Missing executable: $executable" >&2
        exit 1
    fi
done

echo "===== EXECUTION ENVIRONMENT ====="
echo "Job ID: $SLURM_JOB_ID"
echo "Node: $(hostname)"
echo "CPU allocation: $SLURM_CPUS_PER_TASK"

nvidia-smi

# Validate both lookup strategies without instrumentation.
echo "===== DIRECT LOOKUP CORRECTNESS ====="
"$TARGET" --self-test

echo "===== BINARY LOOKUP CORRECTNESS ====="
OURE_FORCE_BINARY_SEARCH=1 \
"$TARGET" --self-test

# Verify that instrumentation preserves correctness.
echo "===== PROFILED DIRECT CORRECTNESS ====="
OURE_PROFILE=1 \
"$TARGET" --self-test

echo "===== PROFILED BINARY CORRECTNESS ====="
OURE_PROFILE=1 OURE_FORCE_BINARY_SEARCH=1 \
"$TARGET" --self-test

# Compare versions with profiling disabled.
for N in 10000 500000 1000000; do

    echo "===== DATASET SIZE: $N ====="

    echo "===== V6.3 BASELINE ====="
    "$BASELINE" "$N" 50

    echo "===== V6.4 UNINSTRUMENTED ====="
    "$TARGET" "$N" 50

done

# Profile lookup strategies independently of normal benchmarks.
: > "$PROFILE_LOG"

for N in 500000 1000000; do

    echo "===== PROFILE DATASET: $N ====="

    echo "===== AUTOMATIC LOOKUP ====="

    OURE_PROFILE=1 \
    "$TARGET" "$N" 50 | tee -a "$PROFILE_LOG"

    echo "===== FORCED BINARY LOOKUP ====="

    OURE_PROFILE=1 OURE_FORCE_BINARY_SEARCH=1 \
    "$TARGET" "$N" 50 | tee -a "$PROFILE_LOG"

done

# Export stage measurements for downstream analysis.
echo "satellites,lookup,pairs,stage,time_ms" > "$PROFILE_CSV"

awk -F, '$1 == "PROFILE_CSV" {
    print $2 "," $3 "," $4 "," $5 "," $6
}' "$PROFILE_LOG" >> "$PROFILE_CSV"

echo "===== BENCHMARK COMPLETED ====="
echo "Profiling log: $PROFILE_LOG"
echo "Profiling CSV: $PROFILE_CSV"
