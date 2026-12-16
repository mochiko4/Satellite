#!/bin/bash
#SBATCH --job-name=oure_real_gpu
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/real/cuda_%j.out
#SBATCH --error=hpc/results/real/cuda_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

echo "===== OURE REAL DATA SCREENING ====="

hostname
nvidia-smi

echo "===== CORRECTNESS TESTS ====="

./hpc/build/collision_real_gpu --self-test

for KM in 1 5 10 25 50 100
do

    echo "===== THRESHOLD: $KM KM ====="

    ./hpc/build/collision_real_gpu \
        hpc/input/real/positions_gpu.txt \
        "$KM" \
        "hpc/results/real/pairs_${KM}km.csv"

done

echo "===== REAL SCREENING COMPLETED ====="
