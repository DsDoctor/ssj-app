package com.dsdoctor.ledger;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;

/** One persisted wake-up for the private SQLite outbox. No data or credentials in job extras. */
public final class SyncJob extends JobService {
    static final int ID = 19443;
    private volatile JobParameters running;

    static void update(Context context, boolean pending) {
        try {
            JobScheduler jobs = context.getSystemService(JobScheduler.class);
            if (jobs == null || (jobs.getPendingJob(ID) != null) == pending) return;
            if (!pending) {
                jobs.cancel(ID);
                return;
            }
            JobInfo.Builder job = new JobInfo.Builder(ID, new ComponentName(context, SyncJob.class))
                .setPersisted(true).setMinimumLatency(8000)
                .setBackoffCriteria(30000, JobInfo.BACKOFF_POLICY_EXPONENTIAL);
            if (Build.VERSION.SDK_INT >= 28) {
                job.setRequiredNetwork(new NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build());
            } else {
                // HomeWifi still verifies and binds a Wi-Fi network before opening any socket.
                job.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY);
            }
            jobs.schedule(job.build());
        } catch (RuntimeException ignored) {
            // The SQLite queue remains intact even when the OS limits scheduling.
        }
    }

    @Override public boolean onStartJob(JobParameters params) {
        running = params;
        LedgerSync.get(this).background(retry -> {
            if (running == params) {
                running = null;
                jobFinished(params, retry);
            }
        });
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        running = null;
        return true;
    }
}
