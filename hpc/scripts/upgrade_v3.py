from pathlib import Path

source = Path("hpc/cuda/v2/collision_grid_gpu.cu")
target = Path("hpc/cuda/v3/collision_grid_gpu_v3.cu")

code = source.read_text()

def replace_once(old, new):
    global code
    if code.count(old) != 1:
        raise RuntimeError("Unexpected source structure: " + old[:80])
    code = code.replace(old, new, 1)

# 1. Add grid dimensions and direct indexing

marker = "// First pass: count matching pairs"

new_code = r'''
struct GridBounds {
    long long minX, minY, minZ;
    long long nx, ny, nz;
    bool enabled;
};

__host__ __device__
long long cellIndex(
    long long x,
    long long y,
    long long z,
    GridBounds g
) {
    x -= g.minX;
    y -= g.minY;
    z -= g.minZ;

    if (x < 0 || x >= g.nx ||
        y < 0 || y >= g.ny ||
        z < 0 || z >= g.nz)
        return -1;

    return (x * g.ny + y) * g.nz + z;
}

// Build the start and end indices of occupied cells
__global__
void buildCellRanges(
    const Cell* cells,
    int n,
    GridBounds grid,
    int* cellStart,
    int* cellEnd
) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;

    if (i >= n)
        return;

    Cell current = cells[i];

    if (current.x == 9223372036854775807LL)
        return;

    long long key = cellIndex(
        current.x, current.y, current.z, grid
    );

    if (key < 0)
        return;

    if (i == 0 || !sameCell(cells[i-1], current))
        cellStart[key] = i;

    if (i == n-1 || !sameCell(cells[i+1], current))
        cellEnd[key] = i + 1;
}

// Calculate safe grid dimensions
GridBounds makeGridBounds(
    const vector<Position>& positions,
    double threshold
) {
    GridBounds g{0,0,0,0,0,0,false};

    long long minX = numeric_limits<long long>::max();
    long long minY = minX;
    long long minZ = minX;

    long long maxX = numeric_limits<long long>::min();
    long long maxY = maxX;
    long long maxZ = maxX;

    bool found = false;

    for (const auto& p : positions) {
        if (!p.valid)
            continue;

        double x = floor(p.x / threshold);
        double y = floor(p.y / threshold);
        double z = floor(p.z / threshold);

        if (!isfinite(x) || !isfinite(y) || !isfinite(z) ||
            abs(x) > 1e12 || abs(y) > 1e12 || abs(z) > 1e12)
            return g;

        long long cx = (long long)x;
        long long cy = (long long)y;
        long long cz = (long long)z;

        minX = min(minX, cx);
        minY = min(minY, cy);
        minZ = min(minZ, cz);

        maxX = max(maxX, cx);
        maxY = max(maxY, cy);
        maxZ = max(maxZ, cz);

        found = true;
    }

    if (!found)
        return g;

    g.minX = minX;
    g.minY = minY;
    g.minZ = minZ;

    g.nx = maxX - minX + 1;
    g.ny = maxY - minY + 1;
    g.nz = maxZ - minZ + 1;

    // Limit additional lookup memory to 512 MiB.
    // Check dimensions before multiplication.
    const long long limit =
        (512LL * 1024 * 1024) / (2 * sizeof(int));

    if (g.nx > limit ||
        g.ny > limit / g.nx ||
        g.nz > limit / (g.nx * g.ny))
        return g;

    g.enabled = true;

    return g;
}

'''

replace_once(marker, new_code + marker)

# 2. Extend the neighbor-search kernel arguments

replace_once(
    "bool writeResults\n)",
    """bool writeResults,
    GridBounds grid,
    const int* cellStart,
    const int* cellEnd
)"""
)

# 3. Replace repeated binary searches

replace_once(
    """int start = findCell(cells, n, target);

                for (int k = start;
                     k < n && sameCell(cells[k], target);
                     k++) {""",
    """int start;
                int end;

                if (grid.enabled) {
                    long long key = cellIndex(
                        target.x, target.y, target.z, grid
                    );

                    if (key < 0)
                        continue;

                    start = cellStart[key];

                    if (start < 0)
                        continue;

                    end = cellEnd[key];
                } else {
                    start = findCell(cells, n, target);
                    end = n;
                }

                for (int k = start;
                     k < end &&
                     (grid.enabled || sameCell(cells[k], target));
                     k++) {"""
)

# 4. Add grid memory allocation and range construction

replace_once(
    "    // First pass: count results",
    r'''
    GridBounds grid = makeGridBounds(
        positions, threshold
    );

    size_t freeGridBytes, totalGridBytes;

    CUDA_CHECK(cudaMemGetInfo(
        &freeGridBytes, &totalGridBytes
    ));

    size_t gridSize = 0;

    if (grid.enabled) {
        gridSize = grid.nx * grid.ny * grid.nz;

        // Keep additional memory below half of
        // currently available GPU memory.
        if (gridSize >
            freeGridBytes / (4 * sizeof(int))) {

            grid.enabled = false;
            gridSize = 0;
        }
    }

    thrust::device_vector<int> d_start(gridSize, -1);
    thrust::device_vector<int> d_end(gridSize, -1);

    auto starts = thrust::raw_pointer_cast(d_start.data());
    auto ends = thrust::raw_pointer_cast(d_end.data());

    if (grid.enabled) {
        buildCellRanges<<<blocks, BLOCK_SIZE>>>(
            c, n, grid, starts, ends
        );

        CUDA_CHECK(cudaGetLastError());
    }

    cout << "Lookup mode: "
         << (grid.enabled
             ? "DIRECT INDEX"
             : "BINARY SEARCH FALLBACK")
         << endl;

    cout << "Lookup memory: "
         << gridSize * 2.0 * sizeof(int) / 1048576.0
         << " MiB" << endl;

    // First pass: count results'''
)

# 5. Update both kernel launches

replace_once(
    "counts, nullptr, nullptr, false",
    """counts, nullptr, nullptr, false,
        grid, starts, ends"""
)

replace_once(
    "counts, offsets, output, true",
    """counts, offsets, output, true,
            grid, starts, ends"""
)

# 6. Update version name

replace_once(
    "OURE CUDA GRID V2",
    "OURE CUDA GRID V3"
)

target.write_text(code)

print("CUDA V3 upgrade successful")
print("Modified:", target)
print("Original V2 preserved:", source)
