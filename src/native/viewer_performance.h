#ifndef NETFLIX_TV_VIEWER_PERFORMANCE_H
#define NETFLIX_TV_VIEWER_PERFORMANCE_H

#include <stdint.h>
#include <time.h>
#include "runtime_paths.h"

#define NTV_VIEWER_PERF_SAMPLES 8192u
#define NTV_VIEWER_PERF_WINDOW_MS 10000.0
#define NTV_VIEWER_PERF_REPORT_MS 2000.0

typedef struct {
    double time_ms, loop_gap_ms, read_ms, read_max_ms, upload_ms, upload_max_ms;
    double draw_ms, swap_ms, upload_to_swap_ms, draw_to_swap_ms;
    uint64_t reads, full_reads, bytes_read, uploads, plane_uploads, draws, new_draws;
    uint64_t sequence_advances, sequence_numbers_skipped, sequence_resets, new_video_swaps;
} NtvViewerPerfSample;

typedef struct {
    NtvViewerPerfSample samples[NTV_VIEWER_PERF_SAMPLES], current;
    unsigned next, count;
    double last_loop_ms, last_report_ms, start_ms, upload_finished_ms, new_draw_ms;
    int swap_interval_requested, swap_interval_actual, swap_interval_status;
    char path[PATH_MAX], temporary_path[PATH_MAX];
} NtvViewerPerf;

static double ntv_viewer_now_ms(void) {
    struct timespec time;
    if (clock_gettime(CLOCK_MONOTONIC, &time)) return 0;
    return time.tv_sec * 1000.0 + time.tv_nsec / 1000000.0;
}

static int ntv_viewer_perf_init(NtvViewerPerf *perf, int requested, int actual, int status) {
    memset(perf, 0, sizeof *perf);
    perf->swap_interval_requested = requested;
    perf->swap_interval_actual = actual;
    perf->swap_interval_status = status;
    return ntv_runtime_path(perf->path, sizeof perf->path, "viewer-performance.json") ||
           ntv_runtime_path(perf->temporary_path, sizeof perf->temporary_path, "viewer-performance.json.tmp");
}

static void ntv_viewer_perf_begin(NtvViewerPerf *perf, double now) {
    memset(&perf->current, 0, sizeof perf->current);
    perf->current.time_ms = now;
    if (!perf->start_ms) perf->start_ms = now;
    if (perf->last_loop_ms && now >= perf->last_loop_ms) perf->current.loop_gap_ms = now - perf->last_loop_ms;
    perf->last_loop_ms = now;
    perf->upload_finished_ms = perf->new_draw_ms = 0;
}

static void ntv_viewer_perf_read(NtvViewerPerf *perf, double duration, uint64_t bytes, int full) {
    NtvViewerPerfSample *s = &perf->current;
    if (duration < 0) duration = 0;
    s->reads++; s->full_reads += full != 0; s->bytes_read += bytes;
    s->read_ms += duration; if (duration > s->read_max_ms) s->read_max_ms = duration;
}

static void ntv_viewer_perf_upload(NtvViewerPerf *perf, double duration, double finished,
                                   unsigned planes, uint32_t previous, uint32_t sequence) {
    NtvViewerPerfSample *s = &perf->current;
    if (duration < 0) duration = 0;
    s->uploads++; s->plane_uploads += planes; s->upload_ms += duration;
    if (duration > s->upload_max_ms) s->upload_max_ms = duration;
    if (!previous || sequence > previous) {
        s->sequence_advances++;
        if (previous && sequence - previous > 1) s->sequence_numbers_skipped += sequence - previous - 1;
    } else if (sequence < previous) s->sequence_resets++;
    perf->upload_finished_ms = finished;
}

static void ntv_viewer_perf_draw(NtvViewerPerf *perf, double duration, double finished, int new_sequence) {
    perf->current.draws++;
    if (duration > 0) perf->current.draw_ms += duration;
    if (new_sequence) { perf->current.new_draws++; perf->new_draw_ms = finished; }
}

static void ntv_viewer_perf_end(NtvViewerPerf *perf, double before_swap, double after_swap) {
    NtvViewerPerfSample *s = &perf->current;
    s->swap_ms = after_swap >= before_swap ? after_swap - before_swap : 0;
    if (s->new_draws) {
        s->new_video_swaps = 1;
        s->draw_to_swap_ms = perf->new_draw_ms > 0 ? after_swap - perf->new_draw_ms : 0;
        s->upload_to_swap_ms = perf->upload_finished_ms > 0 ? after_swap - perf->upload_finished_ms : 0;
    }
    perf->samples[perf->next] = *s;
    perf->next = (perf->next + 1) % NTV_VIEWER_PERF_SAMPLES;
    if (perf->count < NTV_VIEWER_PERF_SAMPLES) perf->count++;
}

static double ntv_viewer_perf_mean(double total, uint64_t count) { return count ? total / (double)count : 0; }

static void ntv_viewer_perf_report(NtvViewerPerf *perf, double now, int force) {
    if (!perf->path[0] || (!force && now - perf->last_report_ms < NTV_VIEWER_PERF_REPORT_MS)) return;
    perf->last_report_ms = now;
    NtvViewerPerfSample total = {0};
    uint64_t loops = 0, loop_gaps = 0, upload_swap_samples = 0, slow_loops = 0;
    double first = now, loop_max = 0, swap_max = 0, upload_swap_max = 0, draw_swap_max = 0;
    for (unsigned i = 0; i < perf->count; i++) {
        const NtvViewerPerfSample *s = &perf->samples[(perf->next + NTV_VIEWER_PERF_SAMPLES - perf->count + i) % NTV_VIEWER_PERF_SAMPLES];
        if (s->time_ms < now - NTV_VIEWER_PERF_WINDOW_MS || s->time_ms > now) continue;
        if (s->time_ms < first) first = s->time_ms;
        loops++; loop_gaps += s->loop_gap_ms > 0; slow_loops += s->loop_gap_ms > 50;
        total.loop_gap_ms += s->loop_gap_ms; if (s->loop_gap_ms > loop_max) loop_max = s->loop_gap_ms;
        total.reads += s->reads; total.full_reads += s->full_reads; total.bytes_read += s->bytes_read; total.read_ms += s->read_ms;
        if (s->read_max_ms > total.read_max_ms) total.read_max_ms = s->read_max_ms;
        total.uploads += s->uploads; total.plane_uploads += s->plane_uploads; total.upload_ms += s->upload_ms;
        if (s->upload_max_ms > total.upload_max_ms) total.upload_max_ms = s->upload_max_ms;
        total.draws += s->draws; total.new_draws += s->new_draws; total.draw_ms += s->draw_ms;
        total.sequence_advances += s->sequence_advances; total.sequence_numbers_skipped += s->sequence_numbers_skipped;
        total.sequence_resets += s->sequence_resets; total.new_video_swaps += s->new_video_swaps;
        total.swap_ms += s->swap_ms; if (s->swap_ms > swap_max) swap_max = s->swap_ms;
        if (s->new_video_swaps) {
            total.draw_to_swap_ms += s->draw_to_swap_ms;
            if (s->draw_to_swap_ms > draw_swap_max) draw_swap_max = s->draw_to_swap_ms;
            if (s->upload_to_swap_ms > 0) { upload_swap_samples++; total.upload_to_swap_ms += s->upload_to_swap_ms; }
            if (s->upload_to_swap_ms > upload_swap_max) upload_swap_max = s->upload_to_swap_ms;
        }
    }
    FILE *f = ntv_private_file(perf->temporary_path);
    if (!f) return;
    struct timespec wall; clock_gettime(CLOCK_REALTIME, &wall);
    double elapsed = now - first;
    fprintf(f, "{\"schemaVersion\":1,\"scope\":\"native-viewer-cpu-timings\",\"updatedAtUnixMs\":%.0f,"
        "\"windowMs\":10000,\"observedWindowMs\":%.3f,\"sampleCapacity\":8192,\"capacityLimited\":%s,"
        "\"gpuCompletionObserved\":false,\"displayScanoutObserved\":false,"
        "\"swapInterval\":{\"requested\":%d,\"actual\":%d,\"setStatus\":%d},"
        "\"renderLoops\":%llu,\"renderLoopsPerSecond\":%.3f,\"loopGapMs\":{\"mean\":%.3f,\"max\":%.3f,\"over50ms\":%llu},"
        "\"frameFile\":{\"readCalls\":%llu,\"fullPayloadReads\":%llu,\"bytesRead\":%llu,\"readMsMean\":%.3f,\"readMsMax\":%.3f},"
        "\"videoTextures\":{\"frameUploads\":%llu,\"planeUploads\":%llu,\"uploadCallsMsMean\":%.3f,\"uploadCallsMsMax\":%.3f},"
        "\"videoDraws\":{\"calls\":%llu,\"newSequenceDraws\":%llu,\"cpuCallMsMean\":%.3f},"
        "\"videoSequences\":{\"advanceEvents\":%llu,\"numbersNotUploaded\":%llu,\"resets\":%llu},"
        "\"swap\":{\"calls\":%llu,\"callMsMean\":%.3f,\"callMsMax\":%.3f,\"returnsContainingNewVideo\":%llu,"
        "\"newVideoUploadToReturnMsMean\":%.3f,\"newVideoUploadToReturnMsMax\":%.3f,"
        "\"newVideoDrawToReturnMsMean\":%.3f,\"newVideoDrawToReturnMsMax\":%.3f}}\n",
        wall.tv_sec * 1000.0 + wall.tv_nsec / 1000000.0, elapsed,
        loops == NTV_VIEWER_PERF_SAMPLES && elapsed < NTV_VIEWER_PERF_WINDOW_MS ? "true" : "false",
        perf->swap_interval_requested, perf->swap_interval_actual, perf->swap_interval_status,
        (unsigned long long)loops, elapsed > 0 ? loops * 1000.0 / elapsed : 0,
        ntv_viewer_perf_mean(total.loop_gap_ms, loop_gaps), loop_max, (unsigned long long)slow_loops,
        (unsigned long long)total.reads, (unsigned long long)total.full_reads, (unsigned long long)total.bytes_read,
        ntv_viewer_perf_mean(total.read_ms,total.reads), total.read_max_ms,
        (unsigned long long)total.uploads, (unsigned long long)total.plane_uploads,
        ntv_viewer_perf_mean(total.upload_ms,total.uploads), total.upload_max_ms,
        (unsigned long long)total.draws, (unsigned long long)total.new_draws, ntv_viewer_perf_mean(total.draw_ms,total.draws),
        (unsigned long long)total.sequence_advances, (unsigned long long)total.sequence_numbers_skipped,
        (unsigned long long)total.sequence_resets, (unsigned long long)loops, ntv_viewer_perf_mean(total.swap_ms,loops), swap_max,
        (unsigned long long)total.new_video_swaps, ntv_viewer_perf_mean(total.upload_to_swap_ms,upload_swap_samples), upload_swap_max,
        ntv_viewer_perf_mean(total.draw_to_swap_ms,total.new_video_swaps), draw_swap_max);
    int ok = !ferror(f); if (fclose(f)) ok = 0;
    if (ok) rename(perf->temporary_path, perf->path);
}

#endif
