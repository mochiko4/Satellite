#!/bin/bash

# Build CUDA spatial-grid implementations for NVIDIA A100.
set -eo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

module load compiler/gcc/12.3
module load cuda/12.3

BUILD_DIR="hpc/build"
mkdir -p "$BUILD_DIR"

# Apply common compiler flags to all implementations.
FLAGS=(
    -O3
    -std=c++17
    -arch=sm_80
    -lineinfo
    -ccbin "$(command -v g++)"
)

echo "===== OURE CUDA BUILD ====="

nvcc --version

for VERSION in 6_3 6_4 6_5 6_6; do

    SOURCE="hpc/cuda/v${VERSION}/collision_grid_gpu_v${VERSION}.cu"
    OUTPUT="${BUILD_DIR}/collision_grid_gpu_v${VERSION}"

    if [[ ! -f "$SOURCE" ]]; then
        echo "Source not found: $SOURCE" >&2
        exit 1
    fi

    echo "Building CUDA V${VERSION}..."

    if [[ "$VERSION" == "6_6" ]]; then

        nvcc "${FLAGS[@]}" \
            -Xcompiler=-fopenmp \
            -Xcompiler=-pthread \
            "$SOURCE" -ldl -o "$OUTPUT"

    elif [[ "$VERSION" == "6_5" ]]; then
        nvcc "${FLAGS[@]}" -Xcompiler=-fopenmp \
            "$SOURCE" -o "$OUTPUT"
    else
        nvcc "${FLAGS[@]}" "$SOURCE" -o "$OUTPUT"
    fi

    echo "Build completed: $OUTPUT"

done

echo "===== BUILD COMPLETED ====="

ls -lh "$BUILD_DIR"
