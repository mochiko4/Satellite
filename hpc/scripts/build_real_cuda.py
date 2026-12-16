from pathlib import Path

source = Path(
    "hpc/cuda/v5/collision_grid_gpu_v5.cu"
)

target = Path(
    "hpc/cuda/real/collision_real_gpu.cu"
)

code = source.read_text()

code = "#include <fstream>\n" + code

start = code.index(
    "        int n = argc > 1 ?"
)

end = code.index(
    "        vector<double> bruteTimes;",
    start
)

reader = r'''
        if (argc != 4)
            throw runtime_error(
                "Usage: collision_real_gpu "
                "INPUT THRESHOLD OUTPUT"
            );

        string inputPath = argv[1];

        double threshold = stod(argv[2]);

        string outputPath = argv[3];

        if (!isfinite(threshold) ||
            threshold < 0.001 ||
            threshold > 1000000.0)
            throw runtime_error("Invalid threshold");

        ifstream input(inputPath);

        if (!input)
            throw runtime_error("Cannot open input");

        int n;

        if (!(input >> n) || n <= 0 || n > 100000)
            throw runtime_error("Invalid object count");

        vector<Position> positions(n);

        for (int i = 0; i < n; i++) {

            auto& p = positions[i];

            if (!(input >> p.x >> p.y >> p.z))
                throw runtime_error(
                    "Invalid coordinate row"
                );

            if (!isfinite(p.x) ||
                !isfinite(p.y) ||
                !isfinite(p.z) ||
                abs(p.x) > 1e12 ||
                abs(p.y) > 1e12 ||
                abs(p.z) > 1e12)
                throw runtime_error(
                    "Invalid coordinate value"
                );

            p.valid = true;
        }

        string extra;

        if (input >> extra)
            throw runtime_error(
                "Unexpected extra input data"
            );

        cout << "Loaded real objects: "
             << n << endl;

'''

code = code[:start] + reader + code[end:]

code = code.replace(
    "        size_t pairCount = 0;",
    """        size_t pairCount = 0;
        vector<Collision> finalPairs;""",
    1
)

code = code.replace(
    "            pairCount = gpu.size();",
    """            pairCount = gpu.size();
            finalPairs = gpu;""",
    1
)

marker = '        cout << "Validation: EXACT PAIR MATCH\\n";'

assert code.count(marker) == 1

exporter = r'''
        ofstream output(outputPath);

        if (!output)
            throw runtime_error(
                "Cannot create output file"
            );

        output << "index_a,index_b,distance_km\n";

        output << setprecision(17);

        for (const auto& pair : finalPairs) {

            output << pair.a << ","
                   << pair.b << ","
                   << pair.distanceKm << "\n";
        }

        output.close();

        if (!output)
            throw runtime_error("Output write failed");

        cout << "Pairs exported: "
             << outputPath << endl;

'''

code = code.replace(
    marker,
    exporter + "\n" + marker,
    1
)

code = code.replace(
    "OURE CUDA GRID V5",
    "OURE REAL CUDA SCREENING"
)

target.parent.mkdir(
    parents=True,
    exist_ok=True
)

target.write_text(code)

print("Real-data CUDA source generated:")
print(target)
