#include <cstdlib>
#include <fstream>
#include <sstream>
#include <map>
#include <array>
#include <ctime>
#include <omp.h>
#include "TLE.h"

// Prevent SGP4 macros from conflicting with CUDA.
#ifdef pi
#undef pi
#endif

#ifdef twopi
#undef twopi
#endif

#ifdef deg2rad
#undef deg2rad
#endif

// Reuse our validated CUDA V5 implementation.
#define main cuda_v5_benchmark_main
#include "../v7_4/collision_grid_gpu_v7_4.cu"
#undef main

struct OrbitalObject {
    string id;
    string name;
    TLE tle;
};

struct Approach {
    double distanceKm;
    long long timestamp;
    double relativeSpeed;
};

string cleanText(string value) {

    auto first = value.find_first_not_of(" \t\r\n");

    if (first == string::npos)
        return "";

    auto last = value.find_last_not_of(" \t\r\n");

    return value.substr(first, last - first + 1);
}

string quoteCSV(const string& value) {

    string result = "\"";

    for (char c : value) {

        if (c == '"')
            result += '"';

        result += c;
    }

    return result + "\"";
}

vector<OrbitalObject> loadCatalog(
    const string& path,
    int limit
) {

    ifstream input(path);

    if (!input)
        throw runtime_error("Cannot open TLE catalog");

    vector<OrbitalObject> objects;

    map<string, bool> seen;

    string line;
    string name;

    int records = 0;
    int duplicates = 0;

    while (getline(input, line)) {

        line = cleanText(line);

        if (line.empty())
            continue;

        if (line.rfind("1 ", 0) != 0) {

            name = line.rfind("0 ", 0) == 0
                ? cleanText(line.substr(2))
                : line;

            continue;
        }

        string line1 = line;
        string line2;

        while (getline(input, line2)) {

            line2 = cleanText(line2);

            if (!line2.empty())
                break;
        }

        if (line1.size() < 69 ||
            line2.size() < 69 ||
            line2.rfind("2 ", 0) != 0 ||
            line1.substr(2, 5) != line2.substr(2, 5))
            throw runtime_error("Malformed TLE record");

        records++;

        string id = cleanText(line1.substr(2, 5));

        if (seen.count(id)) {

            duplicates++;

        } else {

            OrbitalObject object{};

            object.id = id;

            object.name = name.empty()
                ? id : name;

            object.tle.parseLines(
                line1.data(),
                line2.data()
            );

            objects.push_back(object);

            seen[id] = true;
        }

        name.clear();

        if (records >= limit)
            break;
    }

    if (records != limit)
        throw runtime_error("Insufficient TLE records");

    cout << "TLE records: " << records << endl;
    cout << "Duplicates: " << duplicates << endl;
    cout << "Unique objects: " << objects.size() << endl;

    return objects;
}

string formatUTC(long long seconds) {

    time_t value = static_cast<time_t>(seconds);

    tm utc{};

    gmtime_r(&value, &utc);

    ostringstream result;

    result << put_time(
        &utc, "%Y-%m-%dT%H:%M:%SZ"
    );

    return result.str();
}


struct RefinedApproach {
    double distanceKm;
    double timestamp;
    double relativeSpeed;
};

RefinedApproach evaluatePair(
    const OrbitalObject& a,
    const OrbitalObject& b,
    double timestamp
) {
    TLE ta = a.tle;
    TLE tb = b.tle;

    double ra[3]{}, rb[3]{};
    double va[3]{}, vb[3]{};

    double jd = 2440587.5 + timestamp / 86400.0;

    ta.getRV(
        (jd - (ta.rec.jdsatepoch + ta.rec.jdsatepochF)) * 1440.0,
        ra, va
    );

    tb.getRV(
        (jd - (tb.rec.jdsatepoch + tb.rec.jdsatepochF)) * 1440.0,
        rb, vb
    );

    double inf = numeric_limits<double>::infinity();

    if (ta.sgp4Error || tb.sgp4Error)
        return {inf, timestamp, inf};

    double d2 = 0;
    double v2 = 0;

    for (int k = 0; k < 3; k++) {

        if (!isfinite(ra[k]) ||
            !isfinite(rb[k]) ||
            !isfinite(va[k]) ||
            !isfinite(vb[k]))
            return {inf, timestamp, inf};

        double dr = ra[k] - rb[k];
        double dv = va[k] - vb[k];

        d2 += dr * dr;
        v2 += dv * dv;
    }

    return {sqrt(d2), timestamp, sqrt(v2)};
}

RefinedApproach refinePair(
    const OrbitalObject& a,
    const OrbitalObject& b,
    const Approach& sampled,
    double start,
    double finish,
    int step
) {
    double left = max(
        start,
        double(sampled.timestamp) - step
    );

    double right = min(
        finish,
        double(sampled.timestamp) + step
    );

    RefinedApproach best = {
        sampled.distanceKm,
        double(sampled.timestamp),
        sampled.relativeSpeed
    };

    auto test = [&](double t) {
        auto result = evaluatePair(a, b, t);

        if (result.distanceKm < best.distanceKm)
            best = result;

        return result.distanceKm;
    };

    // First search the local interval at <= 1s spacing.
    int segments = max(
        1, int(ceil(right - left))
    );

    for (int i = 0; i <= segments; i++) {
        double t = left +
            (right - left) * i / segments;

        test(t);
    }

    // Refine around the best local sample.
    double lo = max(left, best.timestamp - 1.0);
    double hi = min(right, best.timestamp + 1.0);

    const double ratio = 0.6180339887498949;

    double x1 = hi - ratio * (hi - lo);
    double x2 = lo + ratio * (hi - lo);

    double f1 = test(x1);
    double f2 = test(x2);

    for (int i = 0;
         i < 40 && hi - lo > 0.001;
         i++) {

        if (f1 <= f2) {
            hi = x2;
            x2 = x1;
            f2 = f1;

            x1 = hi - ratio * (hi - lo);
            f1 = test(x1);
        } else {
            lo = x1;
            x1 = x2;
            f1 = f2;

            x2 = lo + ratio * (hi - lo);
            f2 = test(x2);
        }
    }

    test((lo + hi) / 2.0);

    return best;
}

int main(int argc, char** argv) {

    try {

        if (argc != 8)
            throw runtime_error(
                "Usage: conjunction_engine "
                "TLE RECORDS START_UNIX "
                "DURATION_SECONDS STEP_SECONDS "
                "THRESHOLD_KM OUTPUT_DIR"
            );

        string tlePath = argv[1];

        int limit = stoi(argv[2]);

        long long startUnix = stoll(argv[3]);

        int duration = stoi(argv[4]);

        const char* gs = getenv("OURE_GLOBAL_START");
        const char* gf = getenv("OURE_GLOBAL_FINISH");

        double globalStart =
            gs ? stod(gs) : double(startUnix);

        double globalFinish =
            gf ? stod(gf) :
            double(startUnix + duration);

        if (!isfinite(globalStart) ||
            !isfinite(globalFinish) ||
            globalStart > startUnix ||
            globalFinish < startUnix + duration)
            throw runtime_error(
                "Invalid global simulation boundaries"
            );

        int step = stoi(argv[5]);

        double threshold = stod(argv[6]);

        string outputDir = argv[7];

        if (limit <= 0 ||
            limit > 10000 ||
            duration <= 0 ||
            duration > 259200 ||
            step <= 0 ||
            duration % step != 0 ||
            !isfinite(threshold) ||
            threshold < 0.001 ||
            threshold > 1000000)
            throw runtime_error("Invalid simulation parameters");

        auto objects = loadCatalog(tlePath, limit);

        int n = static_cast<int>(objects.size());

        vector<Position> positions(n);

        vector<array<double, 3>> velocities(n);

        GpuWorkspace workspace;

        map<pair<int, int>, Approach> closest;
        map<pair<int, int>, vector<Approach>> candidates;

        double propagationMs = 0;
        double gpuMs = 0;
        double validationMs = 0;

        long long invalidPositions = 0;
        long long pairObservations = 0;

        int timestamps = 0;

        const char* modeEnv =
            std::getenv("OURE_VALIDATION");

        string validationMode =
            modeEnv ? modeEnv : "FULL";

        if (validationMode != "FULL" &&
            validationMode != "SAMPLED" &&
            validationMode != "FAST")
            throw runtime_error(
                "Invalid validation mode"
            );

        long long validationChecks = 0;
        long long validationSkipped = 0;
        long long validationIndex = 0;

        cout << "Validation mode: "
             << validationMode << endl;



        vector<int> propagationErrors(n, 0);

        ofstream invalidLog(
            outputDir + "/invalid_objects.csv"
        );

        if (!invalidLog)
            throw runtime_error(
                "Cannot create invalid object log"
            );

        invalidLog <<
            "timestamp_utc,satellite_id,"
            "satellite_name,sgp4_error,reason\n";


        omp_set_dynamic(0);

        cout << "===== OURE V8.1 HYBRID ENGINE =====\n";
        cout << "CPU threads: "
             << omp_get_max_threads() << endl;

        cout << "Start: "
             << formatUTC(startUnix) << endl;

        cout << "Threshold: "
             << threshold << " km\n";

        ofstream timeline(
            outputDir + "/timeline.csv"
        );

        if (!timeline)
            throw runtime_error("Cannot create timeline");

        timeline <<
            "timestamp_utc,valid_objects,"
            "proximity_pairs,propagation_ms,"
            "gpu_screening_ms\n";

        auto totalStart =
            chrono::steady_clock::now();

        for (int offset = 0;
             offset <= duration;
             offset += step) {

            long long timestamp =
                startUnix + offset;

            // Match the original project's Julian-date method.
            double targetJD =
                2440587.5 +
                static_cast<double>(timestamp) / 86400.0;

            auto begin =
                chrono::steady_clock::now();

            int invalid = 0;

            #pragma omp parallel for schedule(static) reduction(+:invalid)
            for (int i = 0; i < n; i++) {

                // Each iteration owns its mutable SGP4 state.
                TLE local = objects[i].tle;

                double r[3]{};
                double v[3]{};

                double tleJD =
                    local.rec.jdsatepoch +
                    local.rec.jdsatepochF;

                local.getRV(
                    (targetJD - tleJD) * 1440.0,
                    r, v
                );

                bool valid = local.sgp4Error == 0;

                for (int axis = 0; axis < 3; axis++) {

                    valid = valid &&
                        isfinite(r[axis]) &&
                        isfinite(v[axis]) &&
                        abs(r[axis]) <= 1e12;
                }

                positions[i].x = r[0];
                positions[i].y = r[1];
                positions[i].z = r[2];
                positions[i].valid = valid;

                propagationErrors[i] =
                    local.sgp4Error;


                velocities[i] = {
                    v[0], v[1], v[2]
                };

                if (!valid)
                    invalid++;
            }

            auto end =
                chrono::steady_clock::now();

            double currentPropagationMs =
                chrono::duration<double, milli>(
                    end - begin
                ).count();

            propagationMs += currentPropagationMs;

            invalidPositions += invalid;

            if (invalid > 0) {

                for (int i = 0; i < n; i++) {

                    if (positions[i].valid)
                        continue;

                    invalidLog
                        << formatUTC(timestamp) << ","
                        << quoteCSV(objects[i].id) << ","
                        << quoteCSV(objects[i].name) << ","
                        << propagationErrors[i] << ","
                        << (propagationErrors[i] != 0
                            ? "SGP4_ERROR"
                            : "INVALID_COORDINATES")
                        << "\n";
                }
            }


            // Initialize CUDA before measuring screening.
            if (offset == 0)
                workspace.screen(positions, threshold);

            begin = chrono::steady_clock::now();

            auto pairs = workspace.screen(
                positions,
                threshold
            );

            end = chrono::steady_clock::now();

            double currentGpuMs =
                chrono::duration<double, milli>(
                    end - begin
                ).count();

            gpuMs += currentGpuMs;


            bool shouldValidate =
                validationMode == "FULL" ||
                (
                    validationMode == "SAMPLED" &&
                    (
                        validationIndex % 100 == 0 ||
                        timestamp == startUnix + duration
                    )
                );

            validationIndex++;

            if (shouldValidate) {
            // Independent CPU reference at every timestamp.
            begin = chrono::steady_clock::now();

            auto reference = cpuBruteForce(
                positions,
                threshold
            );

            if (!validate(reference, pairs))
                throw runtime_error(
                    "CPU-GPU mismatch at " +
                    formatUTC(timestamp)
                );

            end = chrono::steady_clock::now();

            validationMs +=
                chrono::duration<double, milli>(
                    end - begin
                ).count();


                validationChecks++;
            } else {
                validationSkipped++;
            }

            for (const auto& p : pairs) {

                double speedSquared = 0;

                for (int axis = 0; axis < 3; axis++) {

                    double dv =
                        velocities[p.a][axis] -
                        velocities[p.b][axis];

                    speedSquared += dv * dv;
                }

                auto key = make_pair(p.a, p.b);

                candidates[key].push_back({
                    p.distanceKm,
                    timestamp,
                    sqrt(speedSquared)
                });

                auto previous = closest.find(key);

                if (previous == closest.end() ||
                    p.distanceKm <
                    previous->second.distanceKm) {

                    closest[key] = {
                        p.distanceKm,
                        timestamp,
                        sqrt(speedSquared)
                    };
                }
            }

            pairObservations += pairs.size();

            timestamps++;

            timeline
                << formatUTC(timestamp) << ","
                << n - invalid << ","
                << pairs.size() << ","
                << currentPropagationMs << ","
                << currentGpuMs << "\n";

            if (timestamps == 1 ||
                timestamps % 100 == 0 ||
                offset == duration) {

                cout << formatUTC(timestamp)
                     << " | Valid: " << n - invalid
                     << " | Pairs: " << pairs.size()
                     << endl;
            }
        }

        ofstream events(
            outputDir + "/conjunction_events.csv"
        );

        if (!events)
            throw runtime_error("Cannot create events CSV");

        events <<
            "satellite_a_id,satellite_a_name,"
            "satellite_b_id,satellite_b_name,"
            "sampled_tca_utc,min_distance_km,"
            "relative_speed_km_s\n";

        events << setprecision(15);

        vector<pair<pair<int, int>, Approach>> ordered(
            closest.begin(), closest.end()
        );

        sort(
            ordered.begin(),
            ordered.end(),
            [](const auto& a, const auto& b) {
                return a.second.distanceKm <
                       b.second.distanceKm;
            }
        );

        for (const auto& entry : ordered) {

            const auto& a =
                objects[entry.first.first];

            const auto& b =
                objects[entry.first.second];

            const auto& event = entry.second;

            events
                << quoteCSV(a.id) << ","
                << quoteCSV(a.name) << ","
                << quoteCSV(b.id) << ","
                << quoteCSV(b.name) << ","
                << formatUTC(event.timestamp) << ","
                << event.distanceKm << ","
                << event.relativeSpeed << "\n";
        }


        const auto& readOnlyCandidates = candidates;

        long long candidateCount = 0;

        for (const auto& item : candidates)
            candidateCount += item.second.size();

        cout << "Refinement candidates: "
             << candidateCount << endl;

        auto refinementStart =
            chrono::steady_clock::now();

        vector<RefinedApproach> refined(
            ordered.size()
        );

        #pragma omp parallel for schedule(dynamic, 32)
        for (long long i = 0;
             i < static_cast<long long>(ordered.size());
             i++) {

            const auto& entry = ordered[i];

            RefinedApproach best = {
                entry.second.distanceKm,
                double(entry.second.timestamp),
                entry.second.relativeSpeed
            };

            for (const auto& candidate :
                 readOnlyCandidates.at(entry.first)) {

                auto result = refinePair(
                    objects[entry.first.first],
                    objects[entry.first.second],
                    candidate,
                    globalStart,
                    globalFinish,
                    step
                );

                if (result.distanceKm < best.distanceKm ||
                    (result.distanceKm == best.distanceKm &&
                     result.timestamp < best.timestamp)) {
                    best = result;
                }
            }

            refined[i] = best;
        }

        double refinementMs =
            chrono::duration<double, milli>(
                chrono::steady_clock::now() -
                refinementStart
            ).count();

        ofstream refinedFile(
            outputDir + "/refined_events.csv"
        );

        if (!refinedFile)
            throw runtime_error(
                "Cannot create refined results"
            );

        refinedFile <<
            "satellite_a_id,satellite_a_name,"
            "satellite_b_id,satellite_b_name,"
            "sampled_tca_utc,sampled_distance_km,"
            "refined_tca_unix,refined_distance_km,"
            "relative_speed_km_s,improvement_km\n";

        refinedFile << setprecision(17);

        long long improved = 0;
        double maxImprovement = 0;
        double totalImprovement = 0;

        for (size_t i = 0;
             i < ordered.size(); i++) {

            const auto& entry = ordered[i];

            const auto& a =
                objects[entry.first.first];

            const auto& b =
                objects[entry.first.second];

            const auto& old = entry.second;
            const auto& result = refined[i];

            double improvement =
                old.distanceKm - result.distanceKm;

            if (!isfinite(result.distanceKm) ||
                improvement < -1e-9)
                throw runtime_error(
                    "Invalid refinement result"
                );

            if (improvement > 1e-9)
                improved++;

            maxImprovement = max(
                maxImprovement, improvement
            );

            totalImprovement += improvement;

            refinedFile
                << quoteCSV(a.id) << ","
                << quoteCSV(a.name) << ","
                << quoteCSV(b.id) << ","
                << quoteCSV(b.name) << ","
                << formatUTC(old.timestamp) << ","
                << old.distanceKm << ","
                << result.timestamp << ","
                << result.distanceKm << ","
                << result.relativeSpeed << ","
                << improvement << "\n";
        }

        refinedFile.close();

        if (!refinedFile)
            throw runtime_error(
                "Refined output write failed"
            );

        cout << "\n===== TCA REFINEMENT =====\n";

        cout << "Refined pairs: "
             << refined.size() << endl;

        cout << "Improved pairs: "
             << improved << endl;

        cout << "Maximum improvement: "
             << maxImprovement << " km\n";

        cout << "Mean improvement: "
             << (refined.empty() ? 0.0 :
                 totalImprovement / refined.size())
             << " km\n";

        cout << "Refinement time: "
             << refinementMs << " ms\n";


        invalidLog.close();

        if (!invalidLog)
            throw runtime_error(
                "Invalid object log write failed"
            );

        timeline.close();
        events.close();

        if (!timeline || !events)
            throw runtime_error("Output write failed");

        double wallMs =
            chrono::duration<double, milli>(
                chrono::steady_clock::now() -
                totalStart
            ).count();

        cout << fixed << setprecision(6);

        cout << "\n===== SIMULATION SUMMARY =====\n";

        cout << "Objects: " << n << endl;

        cout << "Timestamps: "
             << timestamps << endl;

        cout << "SGP4 calculations: "
             << static_cast<long long>(n) * timestamps
             << endl;

        cout << "Invalid position observations: "
             << invalidPositions << endl;

        cout << "Total pair observations: "
             << pairObservations << endl;

        cout << "Unique proximity pairs: "
             << closest.size() << endl;

        cout << "Propagation total: "
             << propagationMs << " ms\n";

        cout << "GPU screening total: "
             << gpuMs << " ms\n";

        cout << "CPU validation total: "
             << validationMs << " ms\n";

        cout << "Simulation wall time: "
             << wallMs << " ms\n";


        cout << "Validation checks: "
             << validationChecks << endl;

        cout << "Validation skipped: "
             << validationSkipped << endl;

        if (validationMode == "FULL")
            cout << "Validation: EXACT PAIR MATCH "
                 << "AT EVERY TIMESTAMP\n";

        else if (validationMode == "SAMPLED")
            cout << "Validation: EXACT PAIR MATCH "
                 << "AT CHECKED TIMESTAMPS\n";

        else
            cout << "Validation: DISABLED\n";


        cout << "===== SIMULATION COMPLETED =====\n";

        return 0;

    } catch (const exception& e) {

        cerr << "ERROR: " << e.what() << endl;

        return 1;
    }
}
