from pathlib import Path

source = Path("hpc/cuda/v2/collision_grid_gpu.cu")
target = Path("hpc/cuda/v5/collision_grid_gpu_v5.cu")

code = source.read_text()

start = code.index("vector<Collision> gpuGrid(")
end = code.index(
    "// Exact pair and distance validation",
    start
)

new_pipeline = r'''
// Persistent GPU memory workspace
class GpuWorkspace {

private:

    thrust::device_vector<Position> d_positions;
    thrust::device_vector<Cell> d_cells;
    thrust::device_vector<ull> d_counts;
    thrust::device_vector<ull> d_offsets;
    thrust::device_vector<Collision> d_results;

    size_t inputCapacity = 0;
    size_t resultCapacity = 0;

public:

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
        CUDA_CHECK(cudaMemcpy(
            p,
            positions.data(),
            n * sizeof(Position),
            cudaMemcpyHostToDevice
        ));

        // Reset the extra count element.
        CUDA_CHECK(cudaMemset(
            counts + n,
            0,
            sizeof(ull)
        ));

        // Assign spatial cells.
        assignCells<<<blocks, BLOCK_SIZE>>>(
            p, c, n, threshold
        );

        CUDA_CHECK(cudaGetLastError());

        // Sort only active cells.
        thrust::sort(
            d_cells.begin(),
            d_cells.begin() + n,
            CellLess()
        );

        // Count matching pairs.
        searchNeighbors<<<blocks, BLOCK_SIZE>>>(
            p, c, n, threshold,
            counts, nullptr, nullptr, false
        );

        CUDA_CHECK(cudaGetLastError());

        // Scan only active counts.
        thrust::exclusive_scan(
            d_counts.begin(),
            d_counts.begin() + n + 1,
            d_offsets.begin()
        );

        ull total = d_offsets[n];

        ensureResultCapacity(total);

        if (total > 0) {

            auto output = thrust::raw_pointer_cast(
                d_results.data()
            );

            searchNeighbors<<<blocks, BLOCK_SIZE>>>(
                p, c, n, threshold,
                counts, offsets, output, true
            );

            CUDA_CHECK(cudaGetLastError());
        }

        CUDA_CHECK(cudaDeviceSynchronize());

        vector<Collision> results(total);

        // Copy only actual results, not full capacity.
        if (total > 0) {

            CUDA_CHECK(cudaMemcpy(
                results.data(),
                thrust::raw_pointer_cast(
                    d_results.data()
                ),
                total * sizeof(Collision),
                cudaMemcpyDeviceToHost
            ));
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

'''

code = code[:start] + new_pipeline + code[end:]

# Add tests for buffer reuse and changing workloads.
marker = '    cout << "ALL SELF-TESTS PASSED\\n";'

if code.count(marker) != 1:
    raise RuntimeError("Self-test marker not found")

extra_tests = r'''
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

'''

code = code.replace(
    marker,
    extra_tests + marker,
    1
)

code = code.replace(
    "OURE CUDA GRID V2",
    "OURE CUDA GRID V5"
)

target.parent.mkdir(parents=True, exist_ok=True)

code = code.replace(
    "void selfTest() {",
    "void selfTest() {\n    GpuWorkspace workspace;"
)

code = code.replace(
    "gpuGrid(tests[i].first, 2.0)",
    "gpuGrid(workspace, tests[i].first, 2.0)"
)

code = code.replace(
    "// GPU warm-up",
    "GpuWorkspace workspace;\n\n        // GPU warm-up"
)

code = code.replace(
    "gpuGrid(positions, threshold)",
    "gpuGrid(workspace, positions, threshold)"
)

assert "static GpuWorkspace workspace;" not in code

target.write_text(code)

print("CUDA V5 generated successfully")
print("Persistent GPU workspace implemented")
print("Original CUDA V2 preserved")
