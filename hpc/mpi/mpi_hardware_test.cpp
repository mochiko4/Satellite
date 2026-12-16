#include <mpi.h>
#include <omp.h>
#include <cuda_runtime.h>
#include <iostream>
#include <sstream>
#include <unistd.h>

int main(int argc, char** argv)
{
    int provided;

    MPI_Init_thread(
        &argc, &argv,
        MPI_THREAD_FUNNELED,
        &provided
    );

    int rank, size;

    MPI_Comm_rank(MPI_COMM_WORLD, &rank);
    MPI_Comm_size(MPI_COMM_WORLD, &size);

    char hostname[256]{};
    gethostname(hostname, sizeof(hostname));

    int gpuCount = 0;

    cudaError_t status =
        cudaGetDeviceCount(&gpuCount);

    int threads = 0;

    #pragma omp parallel
    {
        #pragma omp single
        threads = omp_get_num_threads();
    }

    std::ostringstream output;

    output << "MPI Rank: " << rank
           << "/" << size
           << " | Node: " << hostname
           << " | OpenMP threads: " << threads
           << " | Visible GPUs: " << gpuCount
           << " | CUDA status: "
           << cudaGetErrorString(status);

    if (status == cudaSuccess && gpuCount > 0)
    {
        cudaDeviceProp prop{};

        cudaGetDeviceProperties(&prop, 0);

        output << " | GPU: " << prop.name;
    }

    for (int i = 0; i < size; i++)
    {
        MPI_Barrier(MPI_COMM_WORLD);

        if (rank == i)
            std::cout << output.str() << std::endl;
    }

    int localOK =
        provided >= MPI_THREAD_FUNNELED &&
        status == cudaSuccess &&
        gpuCount > 0 &&
        threads == 2;

    int globalOK = 0;

    MPI_Allreduce(
        &localOK, &globalOK, 1,
        MPI_INT, MPI_MIN, MPI_COMM_WORLD
    );

    if (rank == 0)
        std::cout << "Hardware test: "
                  << (globalOK ? "PASSED" : "FAILED")
                  << std::endl;

    MPI_Finalize();

    return globalOK ? 0 : 1;
}
