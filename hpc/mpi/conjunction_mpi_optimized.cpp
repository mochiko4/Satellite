#include <mpi.h>
#include <iostream>
#include <sstream>
#include <string>
#include <cstdlib>
#include <algorithm>

int main(int argc, char** argv)
{
    MPI_Init(&argc, &argv);

    int rank, size;

    MPI_Comm_rank(MPI_COMM_WORLD, &rank);
    MPI_Comm_size(MPI_COMM_WORLD, &size);

    if (argc != 6)
    {
        if (rank == 0)
            std::cerr << "Usage: mpi_engine "
                      << "START DURATION STEP "
                      << "RECORDS THRESHOLD\n";

        MPI_Finalize();
        return 1;
    }

    long long start = std::stoll(argv[1]);
    int duration = std::stoi(argv[2]);
    int step = std::stoi(argv[3]);
    int records = std::stoi(argv[4]);
    double threshold = std::stod(argv[5]);

    if (step <= 0 ||
        duration <= 0 ||
        duration % step != 0 ||
        duration / step < size)
    {
        if (rank == 0)
            std::cerr << "Invalid simulation interval\n";

        MPI_Finalize();
        return 1;
    }

    int intervals = duration / step;

    int begin = intervals * rank / size;
    int end = intervals * (rank + 1) / size;

    long long localStart =
        start + static_cast<long long>(begin) * step;

    int localDuration = (end - begin) * step;

    const char* job = std::getenv("SLURM_JOB_ID");

    if (!job)
    {
        MPI_Finalize();
        return 1;
    }

    std::string folder =
        std::string("hpc/results/mpi/run_") +
        job + "/rank_" + std::to_string(rank);

    std::ostringstream command;

    command
        << "mkdir -p " << folder
        << " && ./hpc/build/conjunction_optimized "
        << "public/data/active.txt "
        << records << " "
        << localStart << " "
        << localDuration << " "
        << step << " "
        << threshold << " "
        << folder
        << " > " << folder << "/engine.out"
        << " 2> " << folder << "/engine.err";

    MPI_Barrier(MPI_COMM_WORLD);

    double t0 = MPI_Wtime();

    int status = std::system(
        command.str().c_str()
    );

    double elapsed = MPI_Wtime() - t0;

    int localOK = status == 0;
    int globalOK = 0;

    double maxTime = 0;

    MPI_Allreduce(
        &localOK, &globalOK,
        1, MPI_INT, MPI_MIN,
        MPI_COMM_WORLD
    );

    MPI_Reduce(
        &elapsed, &maxTime,
        1, MPI_DOUBLE, MPI_MAX,
        0, MPI_COMM_WORLD
    );

    for (int i = 0; i < size; i++)
    {
        MPI_Barrier(MPI_COMM_WORLD);

        if (rank == i)
        {
            std::cout
                << "Rank: " << rank
                << " | Duration: " << localDuration
                << " sec | Runtime: " << elapsed
                << " sec | Status: "
                << (localOK ? "PASS" : "FAIL")
                << std::endl;
        }
    }

    if (rank == 0)
    {
        std::cout
            << "MPI processes: " << size << "\n"
            << "MPI compute wall time: "
            << maxTime << " sec\n"
            << "MPI execution: "
            << (globalOK ? "PASSED" : "FAILED")
            << std::endl;
    }

    MPI_Finalize();

    return globalOK ? 0 : 1;
}
