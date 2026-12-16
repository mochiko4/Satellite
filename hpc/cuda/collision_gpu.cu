
#include <cuda_runtime.h>
#include <omp.h>

#include <iostream>
#include <vector>
#include <random>
#include <chrono>
#include <algorithm>
#include <iomanip>
#include <cstdlib>

using namespace std;

using ull = unsigned long long;

constexpr int BLOCK_SIZE = 256;

#define CUDA_CHECK(call)                              \
do {                                                  \
    cudaError_t err = (call);                         \
    if (err != cudaSuccess) {                         \
        cerr << cudaGetErrorString(err) << endl;      \
        exit(EXIT_FAILURE);                           \
    }                                                 \
} while (0)

struct Satellite {
    double x;
    double y;
    double z;
};

// Sequential CPU implementation
ull collisionCPU(
    const vector<Satellite>& satellites,
    double threshold
) {
    ull count = 0;
    int n = satellites.size();
    double threshold2 = threshold * threshold;

    for (int i = 0; i < n; i++) {

        for (int j = i + 1; j < n; j++) {

            double dx = satellites[i].x - satellites[j].x;
            double dy = satellites[i].y - satellites[j].y;
            double dz = satellites[i].z - satellites[j].z;

            double d2 = dx*dx + dy*dy + dz*dz;

            if (d2 < threshold2)
                count++;
        }
    }

    return count;
}

// Parallel OpenMP implementation
ull collisionOpenMP(
    const vector<Satellite>& satellites,
    double threshold
) {
    ull count = 0;
    int n = satellites.size();
    double threshold2 = threshold * threshold;

    #pragma omp parallel for reduction(+:count) schedule(guided)
    for (int i = 0; i < n; i++) {

        for (int j = i + 1; j < n; j++) {

            double dx = satellites[i].x - satellites[j].x;
            double dy = satellites[i].y - satellites[j].y;
            double dz = satellites[i].z - satellites[j].z;

            double d2 = dx*dx + dy*dy + dz*dz;

            if (d2 < threshold2)
                count++;
        }
    }

    return count;
}

// CUDA GPU implementation
__global__ void collisionGPU(
    const Satellite* satellites,
    int n,
    double threshold2,
    ull* result
) {
    __shared__ Satellite tile[BLOCK_SIZE];
    __shared__ ull counts[BLOCK_SIZE];

    int tid = threadIdx.x;
    int i = blockIdx.x * blockDim.x + tid;

    ull localCount = 0;

    Satellite current = {0.0, 0.0, 0.0};

    if (i < n)
        current = satellites[i];

    // Skip tiles entirely below the diagonal.
    for (int start = blockIdx.x * BLOCK_SIZE;
         start < n;
         start += BLOCK_SIZE) {

        int j = start + tid;

        if (j < n)
            tile[tid] = satellites[j];

        __syncthreads();

        int limit = min(BLOCK_SIZE, n - start);

        if (i < n) {

            for (int k = 0; k < limit; k++) {

                int other = start + k;

                // Avoid duplicate and self comparisons
                if (other > i) {

                    double dx = current.x - tile[k].x;
                    double dy = current.y - tile[k].y;
                    double dz = current.z - tile[k].z;

                    double d2 = dx*dx + dy*dy + dz*dz;

                    if (d2 < threshold2)
                        localCount++;
                }
            }
        }

        __syncthreads();
    }

    counts[tid] = localCount;

    __syncthreads();

    // Parallel block reduction
    for (int stride = BLOCK_SIZE / 2;
         stride > 0;
         stride /= 2) {

        if (tid < stride)
            counts[tid] += counts[tid + stride];

        __syncthreads();
    }

    // One global atomic operation per block
    if (tid == 0)
        atomicAdd(result, counts[0]);
}

double median(vector<double> times) {

    sort(times.begin(), times.end());

    return times[times.size() / 2];
}

int main(int argc, char** argv) {

    int N = argc > 1 ? atoi(argv[1]) : 10000;

    if (N <= 0) {
        cerr << "Invalid satellite count" << endl;
        return 1;
    }

    const int repetitions = 5;
    const double threshold = 50.0;

    vector<Satellite> satellites(N);

    // Reproducible synthetic test dataset
    mt19937 generator(42);

    uniform_real_distribution<double>
        distribution(-10000.0, 10000.0);

    for (int i = 0; i < N; i++) {

        satellites[i].x = distribution(generator);
        satellites[i].y = distribution(generator);
        satellites[i].z = distribution(generator);
    }

    vector<double> cpuTimes;
    vector<double> ompTimes;
    vector<double> gpuTimes;
    vector<double> gpuTotalTimes;

    ull cpuCount = 0;
    ull ompCount = 0;
    ull gpuCount = 0;

    Satellite* d_satellites;
    ull* d_result;

    size_t bytes = N * sizeof(Satellite);

    CUDA_CHECK(cudaMalloc(&d_satellites, bytes));
    CUDA_CHECK(cudaMalloc(&d_result, sizeof(ull)));

    int blocks = (N + BLOCK_SIZE - 1) / BLOCK_SIZE;

    cudaEvent_t startEvent, stopEvent;

    CUDA_CHECK(cudaEventCreate(&startEvent));
    CUDA_CHECK(cudaEventCreate(&stopEvent));

    // GPU warm-up
    CUDA_CHECK(cudaMemcpy(
        d_satellites,
        satellites.data(),
        bytes,
        cudaMemcpyHostToDevice
    ));

    CUDA_CHECK(cudaMemset(d_result, 0, sizeof(ull)));

    collisionGPU<<<blocks, BLOCK_SIZE>>>(
        d_satellites,
        N,
        threshold * threshold,
        d_result
    );

    CUDA_CHECK(cudaGetLastError());
    CUDA_CHECK(cudaDeviceSynchronize());

    for (int r = 0; r < repetitions; r++) {

        auto start = chrono::steady_clock::now();

        cpuCount = collisionCPU(
            satellites, threshold
        );

        auto end = chrono::steady_clock::now();

        cpuTimes.push_back(
            chrono::duration<double>(end-start).count()
        );

        start = chrono::steady_clock::now();

        ompCount = collisionOpenMP(
            satellites, threshold
        );

        end = chrono::steady_clock::now();

        ompTimes.push_back(
            chrono::duration<double>(end-start).count()
        );

        // End-to-end GPU timing
        start = chrono::steady_clock::now();

        CUDA_CHECK(cudaMemcpy(
            d_satellites,
            satellites.data(),
            bytes,
            cudaMemcpyHostToDevice
        ));

        CUDA_CHECK(cudaMemset(
            d_result, 0, sizeof(ull)
        ));

        CUDA_CHECK(cudaEventRecord(startEvent));

        collisionGPU<<<blocks, BLOCK_SIZE>>>(
            d_satellites,
            N,
            threshold * threshold,
            d_result
        );

        CUDA_CHECK(cudaGetLastError());

        CUDA_CHECK(cudaEventRecord(stopEvent));
        CUDA_CHECK(cudaEventSynchronize(stopEvent));

        float milliseconds = 0;

        CUDA_CHECK(cudaEventElapsedTime(
            &milliseconds,
            startEvent,
            stopEvent
        ));

        gpuTimes.push_back(milliseconds / 1000.0);

        CUDA_CHECK(cudaMemcpy(
            &gpuCount,
            d_result,
            sizeof(ull),
            cudaMemcpyDeviceToHost
        ));

        end = chrono::steady_clock::now();

        gpuTotalTimes.push_back(
            chrono::duration<double>(end-start).count()
        );

        if (cpuCount != ompCount ||
            cpuCount != gpuCount) {

            cerr << "Validation FAILED" << endl;
            return 1;
        }
    }

    double cpu = median(cpuTimes);
    double omp = median(ompTimes);
    double gpu = median(gpuTimes);
    double gpuTotal = median(gpuTotalTimes);

    cout << fixed << setprecision(8);

    cout << "\n===== OURE HPC BENCHMARK =====\n";

    cout << "Satellites: " << N << endl;
    cout << "OpenMP threads: "
         << omp_get_max_threads() << endl;

    cout << "CPU candidates: " << cpuCount << endl;
    cout << "OpenMP candidates: " << ompCount << endl;
    cout << "GPU candidates: " << gpuCount << endl;

    cout << "Sequential time: " << cpu << " s\n";
    cout << "OpenMP time: " << omp << " s\n";
    cout << "GPU kernel time: " << gpu << " s\n";
    cout << "GPU total time: " << gpuTotal << " s\n";

    cout << "OpenMP speedup: " << cpu / omp << "x\n";
    cout << "GPU kernel speedup: " << cpu / gpu << "x\n";
    cout << "GPU total speedup: " << cpu / gpuTotal << "x\n";
    cout << "GPU vs OpenMP: " << omp / gpuTotal << "x\n";

    cout << "Validation: COUNT MATCH\n";

    CUDA_CHECK(cudaEventDestroy(startEvent));
    CUDA_CHECK(cudaEventDestroy(stopEvent));

    CUDA_CHECK(cudaFree(d_satellites));
    CUDA_CHECK(cudaFree(d_result));

    return 0;
}
