from pathlib import Path

source = Path(
    "hpc/cuda/v3/collision_grid_gpu_v3.cu"
)

target = Path(
    "hpc/cuda/v3_profile/collision_grid_profile.cu"
)

code = source.read_text()

start = code.index("vector<Collision> gpuGrid(")
end = code.index("// Exact pair and distance validation", start)

function = code[start:end]

def insert_before(marker, label):
    global function

    if function.count(marker) != 1:
        raise RuntimeError("Marker not unique: " + marker)

    function = function.replace(
        marker,
        '    stage("' + label + '");\n\n' + marker,
        1
    )

marker = "    int n = positions.size();"

function = function.replace(
    marker,
    r'''
    auto phaseStart = chrono::steady_clock::now();

    auto stage = [&](const char* name) {
        CUDA_CHECK(cudaDeviceSynchronize());

        auto now = chrono::steady_clock::now();

        double ms = chrono::duration<double, milli>(
            now - phaseStart
        ).count();

        cout << "STAGE | " << name
             << " | " << ms << " ms\n";

        phaseStart = chrono::steady_clock::now();
    };

''' + marker,
    1
)

insert_before(
    "    assignCells<<<",
    "Input allocation and transfer"
)

insert_before(
    "    // Group satellites by spatial cell",
    "Cell assignment"
)

insert_before(
    "    GridBounds grid = makeGridBounds",
    "Sorting"
)

insert_before(
    "    thrust::device_vector<int> d_start",
    "CPU grid bounds and memory checks"
)

insert_before(
    "    if (grid.enabled) {\n        buildCellRanges",
    "Lookup allocation and initialization"
)

insert_before(
    "    // First pass: count results",
    "Cell-range construction and logging"
)

insert_before(
    "    // Calculate output offsets",
    "Neighbor count pass"
)

insert_before(
    "    thrust::device_vector<Collision> d_results",
    "Prefix scan and memory checks"
)

insert_before(
    "    // Second pass: store exact pairs",
    "Result allocation"
)

insert_before(
    "    vector<Collision> results(total);",
    "Neighbor output pass"
)

insert_before(
    "    sortCollisions(results);",
    "Output allocation and transfer"
)

insert_before(
    "    return results;",
    "CPU result sorting"
)

code = code[:start] + function + code[end:]

target.write_text(code)

print("Instrumented V3 created:", target)
