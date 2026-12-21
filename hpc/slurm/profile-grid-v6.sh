#!/bin/bash
#SBATCH --job-name=oure_prof_v6
#SBATCH --account=tutor
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/profiling/nsys/v6_%j.out
#SBATCH --error=hpc/profiling/nsys/v6_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

echo "===== NSIGHT SYSTEMS VERSION ====="
nsys --version

echo "===== PROFILING V6.1 ====="

nsys profile \
--trace=cuda,nvtx \
--sample=none \
--force-overwrite=true \
-o hpc/profiling/nsys/grid_v61_1000000 \
./hpc/build/collision_grid_gpu_v6 1000000 50

echo "===== PROFILING V6.2 ====="

nsys profile \
--trace=cuda,nvtx \
--sample=none \
--force-overwrite=true \
-o hpc/profiling/nsys/grid_v62_1000000 \
./hpc/build/collision_grid_gpu_v6_2 1000000 50

echo "===== PROFILING COMPLETED ====="
