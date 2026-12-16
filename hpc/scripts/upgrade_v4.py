from pathlib import Path

source = Path("hpc/cuda/v3/collision_grid_gpu_v3.cu")
target = Path("hpc/cuda/v4/collision_grid_gpu_v4.cu")

code = source.read_text()

def replace_once(old, new):
    global code
    if code.count(old) != 1:
        raise RuntimeError("Unexpected source structure: " + old[:80])
    code = code.replace(old, new, 1)

# 1. Include CUB
replace_once(
    '#include <cuda_runtime.h>',
    '''#include <cuda_runtime.h>
#include <cub/device/device_radix_sort.cuh>'''
)

# 2. Generate packed spatial keys
marker = "// Find first satellite belonging to a cell"

replace_once(marker, r'''
constexpr long long CELL_BIAS = 1LL << 20;
constexpr ull INVALID_KEY = ~0ULL;

__global__
void packCellKeys(
    const Cell* cells,
    ull* keys,
    int n,
    int* overflow
) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;

    if (i >= n)
        return;

    Cell c = cells[i];

    if (c.x == 9223372036854775807LL) {
        keys[i] = INVALID_KEY;
        return;
    }

    if (c.x < -CELL_BIAS || c.x >= CELL_BIAS ||
        c.y < -CELL_BIAS || c.y >= CELL_BIAS ||
        c.z < -CELL_BIAS || c.z >= CELL_BIAS) {

        atomicExch(overflow, 1);
        keys[i] = INVALID_KEY;
        return;
    }

    ull x = static_cast<ull>(c.x + CELL_BIAS);
    ull y = static_cast<ull>(c.y + CELL_BIAS);
    ull z = static_cast<ull>(c.z + CELL_BIAS);

    keys[i] = (x << 42) | (y << 21) | z;
}

''' + marker)

# 3. Validate coordinates before conversion
marker = "    int blocks = (n + BLOCK_SIZE - 1) / BLOCK_SIZE;"

replace_once(marker, r'''
    for (const auto& pos : positions) {
        if (!pos.valid)
            continue;

        double x = floor(pos.x / threshold);
        double y = floor(pos.y / threshold);
        double z = floor(pos.z / threshold);

        if (!isfinite(x) || !isfinite(y) || !isfinite(z) ||
            abs(x) > 1e12 ||
            abs(y) > 1e12 ||
            abs(z) > 1e12) {

            throw runtime_error("Unsafe spatial coordinate");
        }
    }

''' + marker)

# 4. Replace comparison sort with CUB radix sort
old_sort = '''    thrust::sort(
        d_cells.begin(),
        d_cells.end(),
        CellLess()
    );'''

new_sort = r'''
    {
        thrust::device_vector<ull> keysIn(n);
        thrust::device_vector<ull> keysOut(n);
        thrust::device_vector<Cell> sortedCells(n);
        thrust::device_vector<int> overflow(1, 0);

        auto ki = thrust::raw_pointer_cast(keysIn.data());
        auto ko = thrust::raw_pointer_cast(keysOut.data());
        auto sc = thrust::raw_pointer_cast(sortedCells.data());
        auto flag = thrust::raw_pointer_cast(overflow.data());

        packCellKeys<<<blocks, BLOCK_SIZE>>>(
            c, ki, n, flag
        );

        CUDA_CHECK(cudaGetLastError());

        if (overflow[0] != 0) {

            // Preserve correctness for coordinates
            // outside the packed-key range.
            thrust::sort(
                d_cells.begin(),
                d_cells.end(),
                CellLess()
            );

            cout << "Sort mode: COMPARISON FALLBACK\n";

        } else {

            size_t tempBytes = 0;

            CUDA_CHECK(cub::DeviceRadixSort::SortPairs(
                nullptr,
                tempBytes,
                ki,
                ko,
                c,
                sc,
                n
            ));

            thrust::device_vector<unsigned char>
                tempStorage(tempBytes);

            auto temp = thrust::raw_pointer_cast(
                tempStorage.data()
            );

            CUDA_CHECK(cub::DeviceRadixSort::SortPairs(
                temp,
                tempBytes,
                ki,
                ko,
                c,
                sc,
                n
            ));

            CUDA_CHECK(cudaDeviceSynchronize());

            d_cells.swap(sortedCells);

            // Refresh pointer after swapping buffers.
            c = thrust::raw_pointer_cast(d_cells.data());

            cout << "Sort mode: CUB RADIX SORT\n";

            cout << "Radix temporary memory: "
                 << tempBytes / 1048576.0
                 << " MiB\n";
        }
    }
'''

replace_once(old_sort, new_sort)

# 5. Add additional regression tests
marker = "    for (size_t i = 0; i < tests.size(); i++) {"

replace_once(marker, r'''
    // Packed-key lower boundary
    tests.push_back({
        {{-2097152.0,0,0,true},
         {-2097151.5,0,0,true}}, 1
    });

    // Packed-key upper boundary
    tests.push_back({
        {{2097150.0,0,0,true},
         {2097150.5,0,0,true}}, 1
    });

    // Force comparison-sort fallback
    tests.push_back({
        {{3000000.0,0,0,true},
         {3000000.5,0,0,true}}, 1
    });

    // Sparse cells: force binary-search lookup
    tests.push_back({
        {{0,0,0,true},
         {1,0,0,true},
         {100000,100000,100000,true}}, 1
    });

''' + marker)

# 6. Update version label
replace_once(
    "OURE CUDA GRID V3",
    "OURE CUDA GRID V4"
)

target.parent.mkdir(parents=True, exist_ok=True)
target.write_text(code)

print("CUDA V4 generated successfully")
print("Source:", source)
print("Target:", target)
print("Original V3 preserved")
