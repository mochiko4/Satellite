#!/bin/bash
#SBATCH --job-name=oure_mpi_test
#SBATCH --partition=gpu
#SBATCH --nodes=1
#SBATCH --ntasks=2
#SBATCH --cpus-per-task=2
#SBATCH --gres=gpu:1
#SBATCH --time=00:05:00
#SBATCH --output=hpc/results/mpi/test_%j.out
#SBATCH --error=hpc/results/mpi/test_%j.err

set -euo pipefail

cd "$SLURM_SUBMIT_DIR"

module load compiler/gcc/12.3
module load compiler/openmpi/4.1.5
module load cuda/12.3

export OMP_NUM_THREADS=2
export OMP_DYNAMIC=FALSE
export OMP_PROC_BIND=close
export OMP_PLACES=cores

echo "===== MPI HARDWARE TEST ====="

hostname
nvidia-smi

mpirun -np 2 \
--map-by slot:PE=2 \
--bind-to core \
--report-bindings \
./hpc/build/mpi_hardware_test

echo "===== TEST COMPLETED ====="
