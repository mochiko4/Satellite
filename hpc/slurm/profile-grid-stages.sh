#!/bin/bash
#SBATCH --job-name=grid_stages
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --gres=gpu:1
#SBATCH --time=00:15:00
#SBATCH --output=hpc/results/stages_%j.out
#SBATCH --error=hpc/results/stages_%j.err

set -e

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load cuda/12.3

hostname
nvidia-smi

./hpc/build/collision_grid_profile 1000000 50

