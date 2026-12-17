#include <cuda_runtime.h>

#include <thrust/device_vector.h>
#include <thrust/sort.h>
#include <thrust/scan.h>
#include <thrust/copy.h>
#include <thrust/system/cuda/execution_policy.h>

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
    bool writeResults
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

                int start = findCell(cells, n, target);

                for (int k = start;
                     k < n && sameCell(cells[k], target);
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

// Persistent GPU memory workspace
class GpuWorkspace {

    cudaStream_t stream = nullptr;
    ull* h_total = nullptr;


    Position* h_positions = nullptr;
    Collision* h_results = nullptr;

    size_t hostInputCapacity = 0;
    size_t hostResultCapacity = 0;


private:

    thrust::device_vector<Position> d_positions;
    thrust::device_vector<Cell> d_cells;
    thrust::device_vector<ull> d_counts;
    thrust::device_vector<ull> d_offsets;
    thrust::device_vector<Collision> d_results;

    size_t inputCapacity = 0;
    size_t resultCapacity = 0;

public:

    ~GpuWorkspace() {
        if (stream) cudaStreamSynchronize(stream);
        if (h_positions) cudaFreeHost(h_positions);
        if (h_results) cudaFreeHost(h_results);
        if (h_total) cudaFreeHost(h_total);
        if (stream) cudaStreamDestroy(stream);
    }

    GpuWorkspace() {
        CUDA_CHECK(cudaStreamCreateWithFlags(
            &stream, cudaStreamNonBlocking
        ));

        cudaError_t err = cudaMallocHost(
            reinterpret_cast<void**>(&h_total),
            sizeof(ull)
        );

        if (err != cudaSuccess) {
            cudaStreamDestroy(stream);
            throw runtime_error(cudaGetErrorString(err));
        }
    }
    GpuWorkspace(const GpuWorkspace&) = delete;
    GpuWorkspace& operator=(const GpuWorkspace&) = delete;

    void ensureHostCapacity(size_t n, size_t total) {

        if (n > hostInputCapacity) {
            Position* next = nullptr;
            CUDA_CHECK(cudaMallocHost(
                reinterpret_cast<void**>(&next),
                n * sizeof(Position)
            ));

            if (h_positions) cudaFreeHost(h_positions);

            h_positions = next;
            hostInputCapacity = n;
        }

        if (total > hostResultCapacity) {
            Collision* next = nullptr;
            CUDA_CHECK(cudaMallocHost(
                reinterpret_cast<void**>(&next),
                total * sizeof(Collision)
            ));

            if (h_results) cudaFreeHost(h_results);

            h_results = next;
            hostResultCapacity = total;
        }
    }

    void ensureInputCapacity(size_t n) {

        if (n <= inputCapacity)
            return;

        d_positions.resize(n);
        d_cells.resize(n);
        d_counts.resize(n + 1);
        d_offsets.resize(n + 1);

        inputCapacity = n;
    }

    void ensureResultCapacity(ull total) {

        if (total <= resultCapacity)
            return;

        size_t freeBytes, totalBytes;

        CUDA_CHECK(cudaMemGetInfo(
            &freeBytes, &totalBytes
        ));

        if (total > freeBytes / sizeof(Collision))
            throw runtime_error(
                "Insufficient GPU result memory"
            );

        d_results.resize(total);

        resultCapacity = total;
    }

    vector<Collision> screen(
        const vector<Position>& positions,
        double threshold
    ) {

        if (!isfinite(threshold) || threshold <= 0)
            throw runtime_error("Invalid threshold");

        if (positions.size() >
            static_cast<size_t>(
                numeric_limits<int>::max() - BLOCK_SIZE
            ))
            throw runtime_error("Too many positions");

        int n = static_cast<int>(positions.size());

        if (n == 0)
            return {};

        ensureInputCapacity(n);
        CUDA_CHECK(cudaStreamSynchronize(0));
        ensureHostCapacity(n, 0);

        std::copy(
            positions.begin(),
            positions.end(),
            h_positions
        );

        int blocks =
            (n + BLOCK_SIZE - 1) / BLOCK_SIZE;

        auto p = thrust::raw_pointer_cast(
            d_positions.data()
        );

        auto c = thrust::raw_pointer_cast(
            d_cells.data()
        );

        auto counts = thrust::raw_pointer_cast(
            d_counts.data()
        );

        auto offsets = thrust::raw_pointer_cast(
            d_offsets.data()
        );

        // Upload only the active input positions.
        CUDA_CHECK(cudaMemcpyAsync(
            p,
            h_positions,
            n * sizeof(Position),
            cudaMemcpyHostToDevice,
            stream
        ));

        // Reset the extra count element.
        CUDA_CHECK(cudaMemsetAsync(
            counts + n,
            0,
            sizeof(ull),
            stream
        ));

        // Assign spatial cells.
        assignCells<<<blocks, BLOCK_SIZE, 0, stream>>>(
            p, c, n, threshold
        );

        CUDA_CHECK(cudaGetLastError());

        // Sort only active cells.
        thrust::sort(
            thrust::cuda::par.on(stream),
            d_cells.begin(),
            d_cells.begin() + n,
            CellLess()
        );

        // Count matching pairs.
        searchNeighbors<<<blocks, BLOCK_SIZE, 0, stream>>>(
            p, c, n, threshold,
            counts, nullptr, nullptr, false
        );

        CUDA_CHECK(cudaGetLastError());

        // Scan only active counts.
        thrust::exclusive_scan(
            thrust::cuda::par.on(stream),
            d_counts.begin(),
            d_counts.begin() + n + 1,
            d_offsets.begin()
        );

        CUDA_CHECK(cudaMemcpyAsync(
            h_total,
            offsets + n,
            sizeof(ull),
            cudaMemcpyDeviceToHost,
            stream
        ));

        CUDA_CHECK(cudaStreamSynchronize(stream));

        ull total = *h_total;

        ensureResultCapacity(total);
        CUDA_CHECK(cudaStreamSynchronize(0));
        ensureHostCapacity(n, total);

        if (total > 0) {

            auto output = thrust::raw_pointer_cast(
                d_results.data()
            );

            searchNeighbors<<<blocks, BLOCK_SIZE, 0, stream>>>(
                p, c, n, threshold,
                counts, offsets, output, true
            );

            CUDA_CHECK(cudaGetLastError());
        }



        vector<Collision> results(total);

        // Copy only actual results, not full capacity.
        if (total > 0) {

            CUDA_CHECK(cudaMemcpyAsync(
                h_results,
                thrust::raw_pointer_cast(
                    d_results.data()
                ),
                total * sizeof(Collision),
                cudaMemcpyDeviceToHost,
                stream
            ));
        }

        CUDA_CHECK(cudaStreamSynchronize(stream));

        if (total > 0) {
            std::copy(
                h_results,
                h_results + total,
                results.begin()
            );
        }

        sortCollisions(results);

        return results;
    }
};

// Preserve the existing gpuGrid interface.
// Workspace survives across repeated calls.
vector<Collision> gpuGrid(
    GpuWorkspace& workspace,
    const vector<Position>& positions,
    double threshold
) {
    return workspace.screen(
        positions, threshold
    );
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
    GpuWorkspace workspace;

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

    for (size_t i = 0; i < tests.size(); i++) {

        auto cpu = cpuBruteForce(tests[i].first, 2.0);
        auto grid = cpuGrid(tests[i].first, 2.0);
        auto gpu = gpuGrid(workspace, tests[i].first, 2.0);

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


    // Reuse workspace across changing dataset sizes.
    vector<vector<Position>> reuseTests = {
        vector<Position>(500, {0,0,0,true}),
        {{0,0,0,true},{100,100,100,true}},
        {{0,0,0,true},{1,0,0,true}},
        {},
        {{0,0,0,true},{nan,nan,nan,false}},
        vector<Position>(700, {0,0,0,true}),
        {{0,0,0,true},{3,0,0,true}}
    };

    for (size_t i = 0; i < reuseTests.size(); i++) {

        auto expected = cpuBruteForce(
            reuseTests[i], 2.0
        );

        auto actual = gpuGrid(workspace,
            reuseTests[i], 2.0
        );

        if (!validate(expected, actual))
            throw runtime_error(
                "Workspace reuse test failed"
            );

        cout << "Reuse test " << i + 1
             << ": PASS | Pairs: "
             << actual.size() << endl;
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

        GpuWorkspace workspace;

        // GPU warm-up
        gpuGrid(workspace, positions, threshold);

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

            auto gpu = gpuGrid(workspace, positions, threshold);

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

        cout << "\n===== OURE CUDA GRID V6.2 =====\n";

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
