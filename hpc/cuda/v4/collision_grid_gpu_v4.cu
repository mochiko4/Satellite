#include <cuda_runtime.h>
#include <cub/device/device_radix_sort.cuh>

#include <thrust/device_vector.h>
#include <thrust/sort.h>
#include <thrust/scan.h>
#include <thrust/copy.h>

#include <iostream>
#include <vector>
#include <algorithm>
#include <cmath>
#include <chrono>
#include <random>
#include <iomanip>
#include <stdexcept>
#include <limits>
#include <map>
#include <tuple>
#include <cstdlib>

using namespace std;

using ull = unsigned long long;

constexpr int BLOCK_SIZE = 256;

#define CUDA_CHECK(call) \
do { \
    cudaError_t err = (call); \
    if (err != cudaSuccess) { \
        throw runtime_error(cudaGetErrorString(err)); \
    } \
} while (0)

// Satellite position
struct Position {
    double x, y, z;
    bool valid;
};

// Spatial cell and original satellite index
struct Cell {
    long long x, y, z;
    int id;
};

// Actual collision candidate
struct Collision {
    int a, b;
    double distanceKm;
};

// Compare spatial cell coordinates
struct CellLess {
    __host__ __device__
    bool operator()(const Cell& a,
                    const Cell& b) const {

        if (a.x != b.x)
            return a.x < b.x;

        if (a.y != b.y)
            return a.y < b.y;

        return a.z < b.z;
    }
};

__device__
bool sameCell(const Cell& a, const Cell& b) {
    return a.x == b.x &&
           a.y == b.y &&
           a.z == b.z;
}

// Assign satellites to spatial cells in parallel
__global__
void assignCells(
    const Position* positions,
    Cell* cells,
    int n,
    double cellSize
) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;

    if (i >= n)
        return;

    Position p = positions[i];

    if (!p.valid) {
        cells[i] = {
            9223372036854775807LL,
            9223372036854775807LL,
            9223372036854775807LL,
            i
        };
        return;
    }

    cells[i] = {
        (long long)floor(p.x / cellSize),
        (long long)floor(p.y / cellSize),
        (long long)floor(p.z / cellSize),
        i
    };
}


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

// Find first satellite belonging to a cell
__device__
int findCell(
    const Cell* cells,
    int n,
    Cell target
) {
    int left = 0;
    int right = n;

    CellLess less;

    while (left < right) {
        int mid = left + (right - left) / 2;

        if (less(cells[mid], target))
            left = mid + 1;
        else
            right = mid;
    }

    return left;
}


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

// First pass: count matching pairs
// Second pass: write actual pairs
__global__
void searchNeighbors(
    const Position* positions,
    const Cell* cells,
    int n,
    double threshold,
    ull* counts,
    const ull* offsets,
    Collision* output,
    bool writeResults,
    GridBounds grid,
    const int* cellStart,
    const int* cellEnd
) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;

    if (i >= n)
        return;

    Position p = positions[i];

    if (!p.valid) {
        if (!writeResults)
            counts[i] = 0;
        return;
    }

    long long cx = (long long)floor(p.x / threshold);
    long long cy = (long long)floor(p.y / threshold);
    long long cz = (long long)floor(p.z / threshold);

    double threshold2 = threshold * threshold;

    ull localCount = 0;

    // Search all 27 neighboring cells
    for (int dx = -1; dx <= 1; dx++) {
        for (int dy = -1; dy <= 1; dy++) {
            for (int dz = -1; dz <= 1; dz++) {

                Cell target = {
                    cx + dx,
                    cy + dy,
                    cz + dz,
                    0
                };

                int start;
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
                     k++) {

                    int j = cells[k].id;

                    // Prevent duplicate and self comparisons
                    if (j <= i || !positions[j].valid)
                        continue;

                    Position q = positions[j];

                    double x = p.x - q.x;
                    double y = p.y - q.y;
                    double z = p.z - q.z;

                    double d2 = x*x + y*y + z*z;

                    if (d2 < threshold2) {

                        if (writeResults) {
                            ull index = offsets[i] + localCount;

                            output[index] = {
                                i,
                                j,
                                sqrt(d2)
                            };
                        }

                        localCount++;
                    }
                }
            }
        }
    }

    if (!writeResults)
        counts[i] = localCount;
}

// Sort final collision pairs
void sortCollisions(vector<Collision>& results) {

    sort(results.begin(), results.end(),
        [](const Collision& a, const Collision& b) {

            if (a.a != b.a)
                return a.a < b.a;

            return a.b < b.b;
        });
}

// CPU reference implementation
vector<Collision> cpuBruteForce(
    const vector<Position>& positions,
    double threshold
) {
    vector<Collision> results;

    double threshold2 = threshold * threshold;
    int n = positions.size();

    for (int i = 0; i < n; i++) {

        if (!positions[i].valid)
            continue;

        for (int j = i + 1; j < n; j++) {

            if (!positions[j].valid)
                continue;

            double x = positions[i].x - positions[j].x;
            double y = positions[i].y - positions[j].y;
            double z = positions[i].z - positions[j].z;

            double d2 = x*x + y*y + z*z;

            if (d2 < threshold2)
                results.push_back({i, j, sqrt(d2)});
        }
    }

    return results;
}

// CPU spatial-grid reference
vector<Collision> cpuGrid(
    const vector<Position>& positions,
    double threshold
) {
    using Key = tuple<long long, long long, long long>;

    map<Key, vector<int>> cells;

    int n = positions.size();

    for (int i = 0; i < n; i++) {

        if (!positions[i].valid)
            continue;

        const auto& p = positions[i];

        cells[{
            (long long)floor(p.x / threshold),
            (long long)floor(p.y / threshold),
            (long long)floor(p.z / threshold)
        }].push_back(i);
    }

    vector<Collision> results;

    double threshold2 = threshold * threshold;

    for (const auto& entry : cells) {

        auto [cx, cy, cz] = entry.first;

        for (int dx = -1; dx <= 1; dx++) {
            for (int dy = -1; dy <= 1; dy++) {
                for (int dz = -1; dz <= 1; dz++) {

                    auto it = cells.find({
                        cx + dx,
                        cy + dy,
                        cz + dz
                    });

                    if (it == cells.end())
                        continue;

                    for (int i : entry.second) {
                        for (int j : it->second) {

                            if (j <= i)
                                continue;

                            double x = positions[i].x - positions[j].x;
                            double y = positions[i].y - positions[j].y;
                            double z = positions[i].z - positions[j].z;

                            double d2 = x*x + y*y + z*z;

                            if (d2 < threshold2)
                                results.push_back({i, j, sqrt(d2)});
                        }
                    }
                }
            }
        }
    }

    sortCollisions(results);

    return results;
}

// Complete GPU spatial-grid pipeline
vector<Collision> gpuGrid(
    const vector<Position>& positions,
    double threshold
) {
    int n = positions.size();

    if (n == 0)
        return {};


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

    int blocks = (n + BLOCK_SIZE - 1) / BLOCK_SIZE;

    thrust::device_vector<Position> d_positions(
        positions.begin(), positions.end()
    );

    thrust::device_vector<Cell> d_cells(n);

    // Extra zero element for total count calculation
    thrust::device_vector<ull> d_counts(n + 1, 0);
    thrust::device_vector<ull> d_offsets(n + 1, 0);

    auto p = thrust::raw_pointer_cast(d_positions.data());
    auto c = thrust::raw_pointer_cast(d_cells.data());
    auto counts = thrust::raw_pointer_cast(d_counts.data());
    auto offsets = thrust::raw_pointer_cast(d_offsets.data());

    assignCells<<<blocks, BLOCK_SIZE>>>(
        p, c, n, threshold
    );

    CUDA_CHECK(cudaGetLastError());

    // Group satellites by spatial cell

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

    // First pass: count results
    searchNeighbors<<<blocks, BLOCK_SIZE>>>(
        p, c, n, threshold,
        counts, nullptr, nullptr, false,
        grid, starts, ends
    );

    CUDA_CHECK(cudaGetLastError());

    // Calculate output offsets
    thrust::exclusive_scan(
        d_counts.begin(),
        d_counts.end(),
        d_offsets.begin()
    );

    ull total = d_offsets[n];

    // Prevent unsafe output allocations
    size_t freeBytes, totalBytes;

    CUDA_CHECK(cudaMemGetInfo(&freeBytes, &totalBytes));

    if (total > freeBytes / sizeof(Collision))
        throw runtime_error("Insufficient GPU result memory");

    thrust::device_vector<Collision> d_results(total);

    auto output = thrust::raw_pointer_cast(d_results.data());

    // Second pass: store exact pairs
    if (total > 0) {

        searchNeighbors<<<blocks, BLOCK_SIZE>>>(
            p, c, n, threshold,
            counts, offsets, output, true,
            grid, starts, ends
        );

        CUDA_CHECK(cudaGetLastError());
    }

    CUDA_CHECK(cudaDeviceSynchronize());

    vector<Collision> results(total);

    thrust::copy(
        d_results.begin(),
        d_results.end(),
        results.begin()
    );

    sortCollisions(results);

    return results;
}

// Exact pair and distance validation
bool validate(
    const vector<Collision>& expected,
    const vector<Collision>& actual
) {
    if (expected.size() != actual.size())
        return false;

    for (size_t i = 0; i < expected.size(); i++) {

        if (expected[i].a != actual[i].a ||
            expected[i].b != actual[i].b ||
            !isfinite(actual[i].distanceKm) ||
            abs(expected[i].distanceKm -
                actual[i].distanceKm) > 1e-9) {

            return false;
        }
    }

    return true;
}

// Controlled correctness tests
void selfTest() {

    double nan = numeric_limits<double>::quiet_NaN();

    vector<pair<vector<Position>, size_t>> tests = {

        // Original native test
        {{{0,0,0,true},
          {1,0,0,true},
          {1.5,0,0,true},
          {1000,1000,1000,true},
          {nan,nan,nan,false}}, 3},

        // Exactly at threshold
        {{{0,0,0,true},{2,0,0,true}}, 0},

        // Identical positions
        {{{0,0,0,true},{0,0,0,true}}, 1},

        // Negative coordinates and cell boundary
        {{{-0.5,0,0,true},{0.5,0,0,true}}, 1},

        // Neighboring cells
        {{{1.9,0,0,true},{2.1,0,0,true}}, 1},

        // Outside threshold
        {{{0,0,0,true},{3,0,0,true}}, 0},

        // Empty dataset
        {{}, 0},

        // Single satellite
        {{{0,0,0,true}}, 0},

        // Invalid satellite
        {{{0,0,0,true},{nan,nan,nan,false}}, 0}
    };

    // Dense cluster: 300 satellites, 44,850 pairs
    tests.push_back({
        vector<Position>(300, {0,0,0,true}),
        44850
    });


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

    for (size_t i = 0; i < tests.size(); i++) {

        auto cpu = cpuBruteForce(tests[i].first, 2.0);
        auto grid = cpuGrid(tests[i].first, 2.0);
        auto gpu = gpuGrid(tests[i].first, 2.0);

        if (cpu.size() != tests[i].second ||
            !validate(cpu, grid) ||
            !validate(cpu, gpu)) {

            throw runtime_error(
                "Self-test failed: " + to_string(i + 1)
            );
        }

        cout << "Test " << i + 1
             << ": PASS | Pairs: "
             << gpu.size() << endl;
    }

    cout << "ALL SELF-TESTS PASSED\n";
}

double median(vector<double> values) {

    sort(values.begin(), values.end());

    return values[values.size() / 2];
}

int main(int argc, char** argv) {

    try {

        if (argc > 1 &&
            string(argv[1]) == "--self-test") {

            selfTest();
            return 0;
        }

        int n = argc > 1 ? stoi(argv[1]) : 10000;

        double threshold = argc > 2
            ? stod(argv[2]) : 50.0;

        if (n <= 0 ||
            !isfinite(threshold) ||
            threshold < 0.001 ||
            threshold > 1000000.0)
            throw runtime_error("Invalid input");

        vector<Position> positions(n);

        mt19937 generator(42);

        uniform_real_distribution<double>
            distribution(-10000.0, 10000.0);

        for (auto& p : positions) {

            p.x = distribution(generator);
            p.y = distribution(generator);
            p.z = distribution(generator);
            p.valid = true;
        }

        vector<double> bruteTimes;
        vector<double> gridTimes;
        vector<double> gpuTimes;

        // GPU warm-up
        gpuGrid(positions, threshold);

        size_t pairCount = 0;

        for (int r = 0; r < 5; r++) {

            auto start = chrono::steady_clock::now();

            auto cpu = cpuGrid(positions, threshold);

            auto end = chrono::steady_clock::now();

            gridTimes.push_back(
                chrono::duration<double, milli>(
                    end - start
                ).count()
            );

            start = chrono::steady_clock::now();

            auto gpu = gpuGrid(positions, threshold);

            end = chrono::steady_clock::now();

            gpuTimes.push_back(
                chrono::duration<double, milli>(
                    end - start
                ).count()
            );

            if (!validate(cpu, gpu))
                throw runtime_error("CPU-GPU grid mismatch");

            // Brute-force reference for smaller datasets
            if (n <= 100000) {

                start = chrono::steady_clock::now();

                auto brute = cpuBruteForce(
                    positions, threshold
                );

                end = chrono::steady_clock::now();

                bruteTimes.push_back(
                    chrono::duration<double, milli>(
                        end - start
                    ).count()
                );

                if (!validate(brute, gpu))
                    throw runtime_error("Brute-force mismatch");
            }

            pairCount = gpu.size();
        }

        double gridMs = median(gridTimes);
        double gpuMs = median(gpuTimes);

        cout << fixed << setprecision(6);

        cout << "\n===== OURE CUDA GRID V4 =====\n";

        cout << "Satellites: " << n << endl;
        cout << "Threshold: " << threshold << " km\n";
        cout << "Collision pairs: " << pairCount << endl;

        cout << "CPU grid time: "
             << gridMs << " ms\n";

        cout << "GPU grid total time: "
             << gpuMs << " ms\n";

        cout << "GPU vs CPU grid: "
             << gridMs / gpuMs << "x\n";

        if (!bruteTimes.empty()) {

            double bruteMs = median(bruteTimes);

            cout << "CPU brute-force time: "
                 << bruteMs << " ms\n";

            cout << "GPU vs CPU brute-force: "
                 << bruteMs / gpuMs << "x\n";
        }

        cout << "Validation: EXACT PAIR MATCH\n";

        return 0;

    } catch (const exception& e) {

        cerr << "ERROR: " << e.what() << endl;
        return 1;
    }
}
