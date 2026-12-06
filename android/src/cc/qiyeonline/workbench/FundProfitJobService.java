package cc.qiyeonline.workbench;

import android.app.job.JobParameters;
import android.app.job.JobService;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

public final class FundProfitJobService extends JobService {
    private volatile boolean stopped;

    @Override public boolean onStartJob(JobParameters params) {
        stopped = false;
        new Thread(() -> {
            boolean retry = false;
            try {
                long now = System.currentTimeMillis();
                if (!FundProfitNotifications.canRunJob(this, now)) {
                    jobFinished(params, false);
                    return;
                }
                String owner = FundProfitNotifications.owner(this);
                String revision = FundProfitNotifications.revision(this);
                String date = FundProfitPolicy.dateKey(now);
                JSONObject report = loadReport(now);
                if (!FundProfitNotifications.stillCurrent(this, owner, revision, date, System.currentTimeMillis())) {
                    jobFinished(params, false);
                    return;
                }
                if (report == null) {
                    retry = FundProfitNotifications.retryLater(this);
                } else {
                    FundProfitNotifications.notifyReport(this,
                        report.getDouble("profit"),
                        report.getInt("included"),
                        report.getInt("missing"),
                        report.optString("firstTime", ""),
                        report.optString("lastTime", ""));
                    FundProfitNotifications.resetRetry(this);
                }
            } catch (Exception error) {
                retry = FundProfitNotifications.retryLater(this);
            }
            jobFinished(params, retry && !stopped);
        }, "fund-profit-report").start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        stopped = true;
        return FundProfitNotifications.retryCount(this) < 3;
    }

    private JSONObject loadReport(long now) throws Exception {
        android.content.SharedPreferences prefs = getSharedPreferences("fund-profit-notifications", MODE_PRIVATE);
        String owner = prefs.getString("owner", "");
        if (owner.isEmpty()) return null;
        JSONArray funds = new JSONArray(prefs.getString("funds", "[]"));
        JSONArray withShares = new JSONArray();
        Set<String> codes = new HashSet<>();
        int missing = 0;
        for (int index = 0; index < funds.length(); index++) {
            JSONObject fund = funds.getJSONObject(index);
            double shares = fund.optDouble("shares", Double.NaN);
            if (shares > 0) {
                withShares.put(fund);
                codes.add(fund.getString("code"));
            } else missing++;
        }
        if (codes.isEmpty()) return null;
        String endpoint = "https://qiyeonline.cc.cd/api/fund-quotes?codes="
            + URLEncoder.encode(String.join(",", codes), StandardCharsets.UTF_8.name());
        HttpURLConnection connection = (HttpURLConnection) new URL(endpoint).openConnection();
        connection.setConnectTimeout(10000);
        connection.setReadTimeout(10000);
        connection.setRequestMethod("GET");
        connection.setUseCaches(false);
        connection.setRequestProperty("Accept", "application/json");
        connection.setRequestProperty("User-Agent", "QiyeAndroid-FundReport");
        try {
            if (connection.getResponseCode() != 200) return null;
            StringBuilder text = new StringBuilder();
            try (InputStream stream = connection.getInputStream();
                 BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) text.append(line);
            }
            JSONArray quotes = new JSONObject(text.toString()).optJSONArray("quotes");
            if (quotes == null) return null;
            java.util.Map<String, JSONObject> byCode = new java.util.HashMap<>();
            for (int index = 0; index < quotes.length(); index++) {
                JSONObject quote = quotes.optJSONObject(index);
                if (quote != null) byCode.put(quote.optString("code", ""), quote);
            }
            double total = 0;
            int included = 0;
            String first = "", last = "";
            for (int index = 0; index < withShares.length(); index++) {
                JSONObject fund = withShares.getJSONObject(index);
                JSONObject quote = byCode.get(fund.getString("code"));
                if (quote == null) {
                    missing++;
                    continue;
                }
                double profit = FundProfitPolicy.quoteProfit(
                    quote.optBoolean("estimateAvailable", false),
                    fund.optDouble("shares", Double.NaN),
                    quote.optDouble("nav", Double.NaN),
                    quote.optDouble("estimate", Double.NaN),
                    quote.optString("navDate", ""),
                    quote.optString("estimateTime", ""),
                    now);
                if (!Double.isFinite(profit)) {
                    missing++;
                    continue;
                }
                total += profit;
                included++;
                String time = quote.optString("estimateTime", "");
                if (first.isEmpty() || time.compareTo(first) < 0) first = time;
                if (last.isEmpty() || time.compareTo(last) > 0) last = time;
            }
            if (included == 0) return null;
            return new JSONObject().put("profit", total).put("included", included)
                .put("missing", missing).put("firstTime", shortTime(first)).put("lastTime", shortTime(last));
        } finally {
            connection.disconnect();
        }
    }

    private static String shortTime(String value) {
        int space = value.indexOf(' ');
        return space >= 0 ? value.substring(space + 1, Math.min(value.length(), space + 6)) : value;
    }
}
