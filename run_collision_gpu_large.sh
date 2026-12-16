#!/bin/bash
#SBATCH --job-name=satellite_gpu
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:15:00
#SBATCH --output=hpc/results/gpu_%j.out
#SBATCH --error=hpc/results/gpu_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

export OMP_NUM_THREADS=$SLURM_CPUS_PER_TASK
export OMP_PROC_BIND=close
export OMP_PLACES=cores

echo "===== HARDWARE INFORMATION ====="
hostname
nvidia-smi
lscpu

echo "===== OPENMP CONFIGURATION ====="
echo "CPU threads: $OMP_NUM_THREADS"

echo "===== EXECUTABLE VERIFICATION ====="
ls -lh hpc/build/collision_gpu
ldd hpc/build/collision_gpu

echo "===== BENCHMARK STARTED ====="

for N in 20000 50000 100000
do
    echo "================================"
    echo "Number of satellites: $N"
    echo "================================"

    ./hpc/build/collision_gpu "$N"
done

echo "===== BENCHMARK COMPLETED ====="
