#include <mpi.h>
#include <iostream>

int main(int argc, char** argv)
{
    MPI_Init(&argc, &argv);

    int rank, size, length;
    char hostname[MPI_MAX_PROCESSOR_NAME];

    MPI_Comm_rank(MPI_COMM_WORLD, &rank);
    MPI_Comm_size(MPI_COMM_WORLD, &size);
    MPI_Get_processor_name(hostname, &length);

    std::cout << "Rank " << rank
              << " of " << size
              << " running on " << hostname
              << std::endl;

    int local_value = rank + 1;
    int total = 0;

    MPI_Reduce(&local_value, &total, 1,
               MPI_INT, MPI_SUM, 0,
               MPI_COMM_WORLD);

    if (rank == 0)
    {
        std::cout << "Global sum = "
                  << total << std::endl;
    }

    MPI_Finalize();
    return 0;
}
