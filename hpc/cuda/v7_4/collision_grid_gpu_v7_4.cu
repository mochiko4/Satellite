#include <memory>
#include <unordered_map>
#include <functional>
/*
 * OURE CUDA V6.6 - Spatial Grid Conjunction Detection
 *
 * Optional CUDA event profiling for pipeline bottleneck analysis.
 * Preserves V6.3 spatial screening and memory fallback logic.
 *
 * Profiling: OURE_PROFILE=1
 * Binary lookup: OURE_FORCE_BINARY_SEARCH=1
 */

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
#include <string>
#include <omp.h>
#include <future>
#include <nvtx3/nvToolsExt.h>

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
            throw runtime_error("Unsafe spatial coordinate");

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
    const int* cellEnd,
    int ownerBegin,
    int ownerEnd
) {
    int i = blockIdx.x * blockDim.x + threadIdx.x;

    if (i >= n)
        return;

    if (i < ownerBegin || i >= ownerEnd) {
        if (!writeResults)
            counts[i] = 0;
        return;
    }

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



// Optional scoped NVTX annotations for timeline analysis.
class NvtxRange {
    bool enabled;

public:
    explicit NvtxRange(const char* name) {
        const char* flag = getenv("OURE_NVTX");

        enabled = flag && string(flag) == "1";

        if (enabled)
            nvtxRangePushA(name);
    }

    ~NvtxRange() {
        if (enabled)
            nvtxRangePop();
    }

    NvtxRange(const NvtxRange&) = delete;
    NvtxRange& operator=(const NvtxRange&) = delete;
};

// OpenMP spatial-grid screening with thread-local results.

class CpuGridWorkspace {
public:
    using Key = tuple<long long, long long, long long>;

    struct KeyHash {
        size_t operator()(const Key& key) const noexcept {
            auto [x, y, z] = key;

            size_t seed = std::hash<long long>{}(x);

            seed ^= std::hash<long long>{}(y)
                + 0x9e3779b97f4a7c15ULL
                + (seed << 6) + (seed >> 2);

            seed ^= std::hash<long long>{}(z)
                + 0x9e3779b97f4a7c15ULL
                + (seed << 6) + (seed >> 2);

            return seed;
        }
    };

    using Grid = std::unordered_map<
        Key, vector<int>, KeyHash
    >;


    Grid cells;
    const vector<Position>& positions;
    const double threshold;

    CpuGridWorkspace(
        const vector<Position>& input,
        double distance
    ) : positions(input), threshold(distance) {

        int n = positions.size();

    {
    NvtxRange stage("CPU_GRID_BUILD");
    cells.max_load_factor(0.7f);
    cells.reserve(n);
    // Construct the spatial index before parallel screening.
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

    }


    }
};

vector<Collision> cpuGridOpenMP(
    const vector<Position>& positions,
    double threshold,
    int threads,
    int ownerBegin = 0,
    int ownerEnd = -1,
    const CpuGridWorkspace* prepared = nullptr
) {
    NvtxRange trace("CPU_OPENMP_GRID");


    int n = positions.size();

    if (ownerEnd == -1)
        ownerEnd = n;

    if (ownerBegin < 0 || ownerEnd > n ||
        ownerBegin > ownerEnd || threads < 1)
        throw runtime_error("Invalid CPU owner range");

    if (ownerBegin == ownerEnd)
        return {};


    std::unique_ptr<CpuGridWorkspace> localWorkspace;

    if (!prepared) {
        localWorkspace.reset(
            new CpuGridWorkspace(positions, threshold)
        );
        prepared = localWorkspace.get();
    }

    if (&prepared->positions != &positions ||
        prepared->threshold != threshold)
        throw runtime_error("CPU workspace mismatch");

    using Grid = CpuGridWorkspace::Grid;
    const Grid& cells = prepared->cells;

    const Grid& readOnlyCells = cells;

    vector<const Grid::value_type*> occupiedCells;
    {
    NvtxRange stage("CPU_CELL_PREPARE");
    occupiedCells.reserve(cells.size());

    for (const auto& entry : readOnlyCells) {
        const auto& ids = entry.second;

        auto first = std::lower_bound(
            ids.begin(), ids.end(), ownerBegin
        );

        if (first != ids.end() && *first < ownerEnd)
            occupiedCells.push_back(&entry);
    }

    }

    vector<vector<Collision>> localResults(threads);

    double threshold2 = threshold * threshold;
    long long cellCount = occupiedCells.size();

    // Distribute occupied cells across CPU threads.
    int actualThreads = 0;

    {
    NvtxRange stage("CPU_NEIGHBOR_SEARCH");
    #pragma omp parallel num_threads(threads)
    {
        int tid = omp_get_thread_num();

        if (tid == 0)
            actualThreads = omp_get_num_threads();
        auto& results = localResults[tid];

        #pragma omp for schedule(dynamic, 64)
        for (long long c = 0; c < cellCount; c++) {

            const auto& entry = *occupiedCells[c];
            auto [cx, cy, cz] = entry.first;

            for (int dx = -1; dx <= 1; dx++) {
                for (int dy = -1; dy <= 1; dy++) {
                    for (int dz = -1; dz <= 1; dz++) {

                        auto it = readOnlyCells.find({
                            cx + dx,
                            cy + dy,
                            cz + dz
                        });

                        if (it == readOnlyCells.end())
                            continue;

                        for (int i : entry.second) {

                            if (i < ownerBegin || i >= ownerEnd)
                                continue;
                            for (int j : it->second) {

                                if (j <= i)
                                    continue;

                                double x = positions[i].x -
                                           positions[j].x;

                                double y = positions[i].y -
                                           positions[j].y;

                                double z = positions[i].z -
                                           positions[j].z;

                                double d2 = x*x + y*y + z*z;

                                if (d2 < threshold2)
                                    results.push_back({
                                        i, j, sqrt(d2)
                                    });
                            }
                        }
                    }
                }
            }
        }
    }

    }

    if (actualThreads != threads)
        throw runtime_error("Unexpected OpenMP team size");

    // Merge thread-local candidates after synchronization.
    vector<Collision> results;
    {
    NvtxRange stage("CPU_RESULT_MERGE");
    size_t total = 0;

    for (const auto& local : localResults)
        total += local.size();

    results.reserve(total);

    for (const auto& local : localResults)
        results.insert(
            results.end(),
            local.begin(),
            local.end()
        );

    }

    {
    NvtxRange stage("CPU_RESULT_SORT");
    sortCollisions(results);
    }

    return results;
}

// Complete GPU spatial-grid pipeline

// Persistent GPU memory workspace

// Persistent timing resources avoid per-run event allocation.
class StageProfiler {
    static constexpr int STAGES = 9;

    cudaEvent_t starts[STAGES] = {};
    cudaEvent_t stops[STAGES] = {};

    bool enabled = false;

    void release() noexcept {
        for (int i = 0; i < STAGES; ++i) {
            if (starts[i])
                cudaEventDestroy(starts[i]);

            if (stops[i])
                cudaEventDestroy(stops[i]);
        }
    }

public:
    StageProfiler() {
        const char* flag = getenv("OURE_PROFILE");
        enabled = flag && string(flag) == "1";

        if (!enabled)
            return;

        try {
            for (int i = 0; i < STAGES; ++i) {
                CUDA_CHECK(cudaEventCreate(&starts[i]));
                CUDA_CHECK(cudaEventCreate(&stops[i]));
            }
        } catch (...) {
            release();
            throw;
        }
    }

    ~StageProfiler() {
        release();
    }

    StageProfiler(const StageProfiler&) = delete;
    StageProfiler& operator=(const StageProfiler&) = delete;

    void begin(int stage, cudaStream_t stream) {
        if (enabled)
            CUDA_CHECK(cudaEventRecord(starts[stage], stream));
    }

    void end(int stage, cudaStream_t stream) {
        if (enabled)
            CUDA_CHECK(cudaEventRecord(stops[stage], stream));
    }

    // Collect timings after the existing stream synchronization.
    void report(int n, bool dense, ull pairs) {
        if (!enabled)
            return;

        const char* names[STAGES] = {
            "H2D_transfer",
            "Cell_assignment_and_reset",
            "Thrust_sort",
            "Cell_ranges",
            "Neighbor_count",
            "Exclusive_scan",
            "Pair_count_D2H",
            "Pair_generation",
            "Results_D2H"
        };

        double total = 0.0;

        for (int i = 0; i < STAGES; ++i) {
            float ms = 0.0f;

            CUDA_CHECK(cudaEventElapsedTime(
                &ms, starts[i], stops[i]
            ));

            total += ms;

            cout << "PROFILE_CSV,"
                 << n << ","
                 << (dense ? "DIRECT" : "BINARY") << ","
                 << pairs << ","
                 << names[i] << ","
                 << ms << '\n';
        }

        // Excludes unmeasured host preprocessing and allocation.
        cout << "PROFILE_STAGE_SUM_MS,"
             << total << '\n';
    }
};

class GpuWorkspace {
    StageProfiler profiler;

    int* lookup = nullptr;
    size_t lookupCapacity = 0;
    bool lastDense = false;

    bool ensureLookup(size_t cells) {
        if (cells <= lookupCapacity)
            return true;

        if (lookup) {
            CUDA_CHECK(cudaFree(lookup));
            lookup = nullptr;
            lookupCapacity = 0;
        }

        size_t freeBytes, totalBytes;
        CUDA_CHECK(cudaMemGetInfo(&freeBytes, &totalBytes));

        size_t bytes = 2 * cells * sizeof(int);

        if (bytes > freeBytes / 4)
            return false;

        int* next = nullptr;
        cudaError_t err = cudaMalloc(
            reinterpret_cast<void**>(&next), bytes
        );

        if (err == cudaErrorMemoryAllocation) {
            cudaGetLastError();
            return false;
        }

        if (err != cudaSuccess) {
            throw runtime_error(cudaGetErrorString(err));
        }
        lookup = next;
        lookupCapacity = cells;
        return true;
    }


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

    bool denseLookupUsed() const {
        return lastDense;
    }

    ~GpuWorkspace() {
        if (stream) cudaStreamSynchronize(stream);
        if (lookup) cudaFree(lookup);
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
        double threshold,
        int ownerBegin = 0,
        int ownerEnd = -1
    ) {

        if (!isfinite(threshold) || threshold <= 0)
            throw runtime_error("Invalid threshold");

        if (positions.size() >
            static_cast<size_t>(
                numeric_limits<int>::max() - BLOCK_SIZE
            ))
            throw runtime_error("Too many positions");

        int n = static_cast<int>(positions.size());

        if (ownerEnd == -1)
            ownerEnd = n;

        if (ownerBegin < 0 || ownerEnd > n ||
            ownerBegin > ownerEnd)
            throw runtime_error("Invalid GPU owner range");

        if (n == 0 || ownerBegin == ownerEnd)
            return {};

        NvtxRange trace("GPU_SCREENING_PIPELINE");

        GridBounds grid = makeGridBounds(positions, threshold);

        if (getenv("OURE_FORCE_BINARY_SEARCH"))
            grid.enabled = false;

        ensureInputCapacity(n);
        CUDA_CHECK(cudaStreamSynchronize(0));
        ensureHostCapacity(n, 0);

        size_t cellCount = 0;

        if (grid.enabled) {
            cellCount = static_cast<size_t>(
                grid.nx * grid.ny * grid.nz
            );

            grid.enabled = ensureLookup(cellCount);
        }

        lastDense = grid.enabled;

        int* cellStart = grid.enabled ? lookup : nullptr;
        int* cellEnd = grid.enabled
            ? lookup + lookupCapacity : nullptr;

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

        profiler.begin(0, stream);
        // Upload only the active input positions.
        CUDA_CHECK(cudaMemcpyAsync(
            p,
            h_positions,
            n * sizeof(Position),
            cudaMemcpyHostToDevice,
            stream
        ));

        profiler.end(0, stream);
        profiler.begin(1, stream);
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

        profiler.end(1, stream);
        profiler.begin(2, stream);
        // Sort only active cells.
        thrust::sort(
            thrust::cuda::par.on(stream),
            d_cells.begin(),
            d_cells.begin() + n,
            CellLess()
        );

        profiler.end(2, stream);
        profiler.begin(3, stream);
        if (grid.enabled) {
            CUDA_CHECK(cudaMemsetAsync(
                cellStart, -1,
                cellCount * sizeof(int), stream
            ));

            buildCellRanges<<<blocks, BLOCK_SIZE, 0, stream>>>(
                c, n, grid, cellStart, cellEnd
            );

            CUDA_CHECK(cudaGetLastError());
        }

        profiler.end(3, stream);
        profiler.begin(4, stream);
        // Count matching pairs.
        searchNeighbors<<<blocks, BLOCK_SIZE, 0, stream>>>(
            p, c, n, threshold,
            counts, nullptr, nullptr, false, grid, cellStart, cellEnd,
            ownerBegin, ownerEnd
        );

        CUDA_CHECK(cudaGetLastError());

        profiler.end(4, stream);
        profiler.begin(5, stream);
        // Scan only active counts.
        thrust::exclusive_scan(
            thrust::cuda::par.on(stream),
            d_counts.begin(),
            d_counts.begin() + n + 1,
            d_offsets.begin()
        );

        profiler.end(5, stream);
        profiler.begin(6, stream);
        CUDA_CHECK(cudaMemcpyAsync(
            h_total,
            offsets + n,
            sizeof(ull),
            cudaMemcpyDeviceToHost,
            stream
        ));

        profiler.end(6, stream);
        CUDA_CHECK(cudaStreamSynchronize(stream));

        ull total = *h_total;

        ensureResultCapacity(total);
        CUDA_CHECK(cudaStreamSynchronize(0));
        ensureHostCapacity(n, total);

        profiler.begin(7, stream);
        if (total > 0) {

            auto output = thrust::raw_pointer_cast(
                d_results.data()
            );

            searchNeighbors<<<blocks, BLOCK_SIZE, 0, stream>>>(
                p, c, n, threshold,
                counts, offsets, output, true, grid, cellStart, cellEnd,
                ownerBegin, ownerEnd
            );

            CUDA_CHECK(cudaGetLastError());
        }



        profiler.end(7, stream);
        vector<Collision> results(total);

        profiler.begin(8, stream);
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

        profiler.end(8, stream);
        CUDA_CHECK(cudaStreamSynchronize(stream));
        profiler.report(n, grid.enabled, total);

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


// Concurrent CPU-GPU screening with disjoint pair ownership.
vector<Collision> hybridGrid(
    GpuWorkspace& workspace,
    const vector<Position>& positions,
    double threshold,
    int cpuThreads,
    int cpuPercent,
    const CpuGridWorkspace* prepared = nullptr
) {
    if (cpuPercent < 0 || cpuPercent > 100)
        throw runtime_error("Invalid CPU workload percentage");

    if (cpuThreads < 1)
        throw runtime_error("Invalid CPU thread count");

    if (!isfinite(threshold) || threshold <= 0)
        throw runtime_error("Invalid hybrid threshold");

    if (positions.size() >
        static_cast<size_t>(
            numeric_limits<int>::max() - BLOCK_SIZE
        ))
        throw runtime_error("Too many positions");

    int n = static_cast<int>(positions.size());

    int split = static_cast<int>(
        static_cast<long long>(n) * cpuPercent / 100
    );

    string rangeName =
        "HYBRID_CPU_" + to_string(cpuPercent) +
        "_GPU_" + to_string(100 - cpuPercent);

    NvtxRange hybridTrace(rangeName.c_str());

    // Preserve full-dataset access for both processors.
    if (split == 0)
        return workspace.screen(positions, threshold);

    if (split == n)
        return cpuGridOpenMP(
            positions, threshold, cpuThreads, 0, -1, prepared
        );

    // Launch the CPU screening task asynchronously.
    auto cpuTask = std::async(
        std::launch::async,
        [&positions, threshold, cpuThreads, split, prepared]() {
            NvtxRange cpuTrace("HYBRID_CPU_TASK");

            omp_set_dynamic(0);

            return cpuGridOpenMP(
                positions,
                threshold,
                cpuThreads,
                0,
                split,
                prepared
            );
        }
    );

    // Execute GPU screening on the calling host thread.
    vector<Collision> gpuResults;

    {
        NvtxRange gpuTrace("HYBRID_GPU_TASK");

        gpuResults = workspace.screen(
            positions,
            threshold,
            split,
            n
        );
    }

    // Synchronize and combine disjoint candidate sets.
    vector<Collision> cpuResults;

    {
        NvtxRange waitTrace("HYBRID_CPU_WAIT");

        cpuResults = cpuTask.get();
    }

    NvtxRange mergeTrace("HYBRID_MERGE");

    cpuResults.reserve(
        cpuResults.size() + gpuResults.size()
    );

    cpuResults.insert(
        cpuResults.end(),
        gpuResults.begin(),
        gpuResults.end()
    );

    sortCollisions(cpuResults);

    return cpuResults;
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

        for (int threads : {1, 2, 4}) {
            auto parallel = cpuGridOpenMP(
                tests[i].first, 2.0, threads
            );

            if (!validate(cpu, parallel))
                throw runtime_error(
                    "OpenMP self-test failed: " +
                    to_string(i + 1) +
                    " Threads: " + to_string(threads)
                );
        }
        auto gpu = gpuGrid(workspace, tests[i].first, 2.0);

        // Validate hybrid screening across ownership ratios.
        for (int cpuPercent : {0, 5, 10, 20, 30, 50, 100}) {

            auto hybrid = hybridGrid(
                workspace,
                tests[i].first,
                2.0,
                3,
                cpuPercent
            );

            if (!validate(cpu, hybrid))
                throw runtime_error(
                    "Hybrid self-test failed: " +
                    to_string(i + 1) +
                    " CPU ownership: " +
                    to_string(cpuPercent)
                );
        }

        cout << "Hybrid ownership tests: PASS\n";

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


    // Explicit CPU workspace reuse validation.
    for (const auto& data : reuseTests) {
        for (double distance : {2.0, 4.0}) {

            const CpuGridWorkspace prepared(
                data, distance
            );

            auto expected = cpuBruteForce(
                data, distance
            );

            for (int repeat = 0; repeat < 2; repeat++) {

                auto actual = cpuGridOpenMP(
                    data, distance, 2,
                    0, -1, &prepared
                );

                if (!validate(expected, actual))
                    throw runtime_error(
                        "CPU workspace reuse failed"
                    );

                auto hybrid = hybridGrid(
                    workspace, data, distance,
                    2, 50, &prepared
                );

                if (!validate(expected, hybrid))
                    throw runtime_error(
                        "Hybrid workspace reuse failed"
                    );
            }
        }
    }

    cout << "CPU WORKSPACE REUSE TESTS PASSED" << endl;

    cout << "ALL SELF-TESTS PASSED\n";
}

double median(vector<double> values) {

    sort(values.begin(), values.end());

    return values[values.size() / 2];
}

int main(int argc, char** argv) {

    omp_set_dynamic(0);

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

        const vector<int> threadCounts = {1, 2, 4};

        map<int, vector<double>> ompTimes;

        const vector<int> hybridRatios = {
            0, 5, 10, 20, 30, 50, 100
        };

        map<int, vector<double>> hybridTimes;

        const int hybridCpuThreads = 3;

        GpuWorkspace workspace;

        auto buildStart = chrono::steady_clock::now();

        const CpuGridWorkspace cpuWorkspace(
            positions, threshold
        );

        auto buildEnd = chrono::steady_clock::now();

        cout << "CPU workspace setup: "
             << chrono::duration<double, milli>(
                    buildEnd - buildStart
                ).count()
             << " ms\\n";


        // OpenMP runtime warm-up.
        for (int threads : threadCounts) {
            #pragma omp parallel num_threads(threads)
            {
                #pragma omp barrier
            }
        }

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

            for (int threads : threadCounts) {

                auto ompStart = chrono::steady_clock::now();

                auto parallel = cpuGridOpenMP(
                    positions, threshold, threads, 0, -1, &cpuWorkspace
                );

                auto ompEnd = chrono::steady_clock::now();

                ompTimes[threads].push_back(
                    chrono::duration<double, milli>(
                        ompEnd - ompStart
                    ).count()
                );

                if (!validate(cpu, parallel) ||
                    !validate(gpu, parallel))
                    throw runtime_error(
                        "OpenMP pair mismatch"
                    );
            }

            // Benchmark concurrent CPU-GPU screening.
            for (int cpuPercent : hybridRatios) {

                auto hybridStart =
                    chrono::steady_clock::now();

                auto hybrid = hybridGrid(
                    workspace,
                    positions,
                    threshold,
                    hybridCpuThreads,
                    cpuPercent,
                    &cpuWorkspace
                );

                auto hybridEnd =
                    chrono::steady_clock::now();

                hybridTimes[cpuPercent].push_back(
                    chrono::duration<double, milli>(
                        hybridEnd - hybridStart
                    ).count()
                );

                if (!validate(cpu, hybrid))
                    throw runtime_error(
                        "Hybrid pair mismatch"
                    );
            }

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

        cout << "\n===== OURE CUDA GRID V7.4 =====\n";

        cout << "Lookup mode: "
             << (workspace.denseLookupUsed()
                 ? "DIRECT CELL RANGES"
                 : "BINARY SEARCH FALLBACK")
             << endl;

        cout << "Satellites: " << n << endl;
        cout << "Threshold: " << threshold << " km\n";
        cout << "Collision pairs: " << pairCount << endl;

        cout << "CPU grid time: "
             << gridMs << " ms\n";

        cout << "GPU grid total time: "
             << gpuMs << " ms\n";

        cout << "GPU vs CPU grid: "
             << gridMs / gpuMs << "x\n";

        cout << "\n===== OPENMP PERFORMANCE =====\n";

        double ompOneMs = median(ompTimes.at(1));

        for (int threads : threadCounts) {

            double ompMs = median(ompTimes.at(threads));

            double speedup = ompOneMs / ompMs;

            double efficiency =
                (speedup / threads) * 100.0;

            cout << "OpenMP threads: "
                 << threads << "\n";

            cout << "OpenMP time: "
                 << ompMs << " ms\n";

            cout << "Speedup vs sequential CPU: "
                 << gridMs / ompMs << "x\n";

            cout << "OpenMP scaling speedup: "
                 << speedup << "x\n";

            cout << "Parallel efficiency: "
                 << efficiency << "%\n";

            cout << "GPU vs OpenMP: "
                 << ompMs / gpuMs << "x\n";

            cout << "OpenMP validation: EXACT PAIR MATCH\n";

            cout << "------------------------------\n";
        }

        cout << "\n===== HYBRID PERFORMANCE =====\n";

        double gpuOnlyMs = median(hybridTimes.at(0));

        double bestHybridMs =
            numeric_limits<double>::infinity();

        int bestRatio = -1;

        for (int cpuPercent : hybridRatios) {

            double hybridMs =
                median(hybridTimes.at(cpuPercent));

            cout << "CPU ownership: "
                 << cpuPercent << "%\n";

            cout << "GPU ownership: "
                 << 100 - cpuPercent << "%\n";

            cout << "Hybrid time: "
                 << hybridMs << " ms\n";

            cout << "Speedup vs sequential CPU: "
                 << gridMs / hybridMs << "x\n";

            cout << "Speedup vs GPU-only: "
                 << gpuOnlyMs / hybridMs << "x\n";

            cout << "Validation: EXACT PAIR MATCH\n";

            cout << "HYBRID_CSV,"
                 << positions.size() << ","
                 << cpuPercent << ","
                 << 100 - cpuPercent << ","
                 << hybridMs << ","
                 << gridMs / hybridMs << ","
                 << gpuOnlyMs / hybridMs << "\n";

            if (hybridMs < bestHybridMs) {
                bestHybridMs = hybridMs;
                bestRatio = cpuPercent;
            }

            cout << "------------------------------\n";
        }

        cout << "BENCHMARK_SELECTED_CPU_PERCENT,"
             << bestRatio << endl;

        cout << "Best CPU ownership: "
             << bestRatio << "%\n";

        cout << "Best GPU ownership: "
             << 100 - bestRatio << "%\n";

        cout << "Best execution time: "
             << bestHybridMs << " ms\n";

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
