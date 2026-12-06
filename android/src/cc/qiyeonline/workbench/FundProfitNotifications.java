package cc.qiyeonline.workbench;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

final class FundProfitNotifications {
    static final String ACTION_ALARM = "cc.qiyeonline.workbench.FUND_PROFIT_ALARM";
    static final int JOB_ID = 1040;
    private static final int ALARM_REQUEST = 3;
    private static final String CHANNEL = "fund-profit-reminders";
    private static final String NOTIFICATION_TAG = "fund-profit-daily";

    private FundProfitNotifications() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("fund-profit-notifications", Context.MODE_PRIVATE);
    }

    private static NotificationManager notifications(Context context) {
        return context.getSystemService(NotificationManager.class);
    }

    private static void channel(Context context) {
        NotificationChannel channel = new NotificationChannel(CHANNEL, "基金盈亏日报", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("每个交易日 14:40 推送今日基金盘中估算");
        channel.enableVibration(true);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        notifications(context).createNotificationChannel(channel);
    }

    private static boolean channelAllowed(Context context) {
        channel(context);
        NotificationChannel value = notifications(context).getNotificationChannel(CHANNEL);
        return value != null && value.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    private static PendingIntent alarmIntent(Context context) {
        Intent intent = new Intent(context, ReminderReceiver.class).setAction(ACTION_ALARM);
        return PendingIntent.getBroadcast(context, ALARM_REQUEST, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static boolean hasShares(JSONArray funds) {
        for (int index = 0; index < funds.length(); index++) {
            JSONObject fund = funds.optJSONObject(index);
            if (fund != null && fund.optDouble("shares", Double.NaN) > 0) return true;
        }
        return false;
    }

    private static JSONArray storedFunds(Context context) {
        try {
            return new JSONArray(prefs(context).getString("funds", "[]"));
        } catch (Exception error) {
            return new JSONArray();
        }
    }

    private static String digest(String value) throws Exception {
        byte[] bytes = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder();
        for (byte item : bytes) result.append(String.format("%02x", item & 0xff));
        return result.toString();
    }

    static synchronized JSONObject sync(Context context, JSONObject snapshot, String owner) throws Exception {
        if (owner.isEmpty() || owner.length() > 200) throw new Exception("账号信息不正确");
        JSONArray input = snapshot.optJSONArray("funds");
        if (input == null || input.length() > 100) throw new Exception("基金持仓数量不正确");
        Map<String, JSONObject> unique = new LinkedHashMap<>();
        for (int index = 0; index < input.length(); index++) {
            JSONObject item = input.optJSONObject(index);
            if (item == null) throw new Exception("基金持仓数据不正确");
            String code = item.optString("code", "");
            if (!code.matches("\\d{6}")) throw new Exception("基金代码不正确");
            String name = item.optString("name", "");
            if (name.length() > 80 || name.matches("(?s).*[\\r\\n<>].*")) throw new Exception("基金名称不正确");
            double shares = item.optDouble("shares", Double.NaN);
            if (item.has("shares") && !item.isNull("shares")
                && (!Double.isFinite(shares) || shares < 0)) throw new Exception("基金份额不正确");
            JSONObject clean = new JSONObject().put("code", code).put("name", name)
                .put("shares", item.isNull("shares") || !item.has("shares") ? JSONObject.NULL : shares);
            JSONObject previous = unique.get(code);
            if (previous != null && Double.compare(previous.optDouble("shares", Double.NaN), shares) != 0) {
                previous.put("shares", JSONObject.NULL);
            } else if (previous == null) unique.put(code, clean);
        }
        JSONArray funds = new JSONArray();
        for (JSONObject item : unique.values()) funds.put(item);
        String revision = digest(owner + "\n" + funds);
        String previousOwner = prefs(context).getString("owner", "");
        String previousRevision = prefs(context).getString("revision", "");
        boolean changedOwner = !previousOwner.equals(owner);
        boolean changedSnapshot = !previousRevision.equals(revision);
        if (changedOwner || changedSnapshot) cancelScheduled(context);
        SharedPreferences.Editor edit = prefs(context).edit()
            .putString("owner", owner)
            .putString("funds", funds.toString())
            .putString("revision", revision)
            .putLong("updatedAt", snapshot.optLong("updatedAt", System.currentTimeMillis()))
            .remove("error");
        if (changedOwner) edit.remove("lastDate").putInt("retryCount", 0);
        edit.commit();
        if (changedOwner || changedSnapshot) notifications(context).cancel(NOTIFICATION_TAG, 1);
        schedule(context);
        return state(context);
    }

    static synchronized void schedule(Context context) {
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent alarm = alarmIntent(context);
        alarms.cancel(alarm);
        JSONArray funds = storedFunds(context);
        boolean active = NativeReminders.enabled(context) && NativeReminders.permitted(context)
            && channelAllowed(context) && hasShares(funds);
        if (!active) {
            ((JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE)).cancel(JOB_ID);
            prefs(context).edit().putLong("nextAt", 0).apply();
            return;
        }
        long now = System.currentTimeMillis();
        long next = FundProfitPolicy.nextDaily(now);
        try {
            if (NativeReminders.exact(context)) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, alarm);
            else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, alarm);
            prefs(context).edit().putLong("nextAt", next).remove("error").apply();
        } catch (SecurityException error) {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, alarm);
            prefs(context).edit().putLong("nextAt", next).apply();
        }
    }

    static synchronized void onAlarm(Context context) {
        schedule(context);
        long now = System.currentTimeMillis();
        if (!NativeReminders.enabled(context) || !NativeReminders.permitted(context) || !channelAllowed(context)) return;
        if (!hasShares(storedFunds(context))) return;
        String date = FundProfitPolicy.dateKey(now);
        if (date.equals(prefs(context).getString("lastDate", "")) || !FundProfitPolicy.withinReportWindow(now)) return;
        if (FundProfitPolicy.weekend(now)) {
            notifyDaily(context, "今日基金休市", "周末不更新基金估值，今天不计算盈亏。", date);
            return;
        }
        prefs(context).edit().putInt("retryCount", 0).apply();
        enqueue(context);
    }

    static void enqueue(Context context) {
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(context, FundProfitJobService.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setBackoffCriteria(5 * 60_000L, JobInfo.BACKOFF_POLICY_LINEAR)
            .build();
        ((JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE)).schedule(job);
    }

    static boolean canRunJob(Context context, long now) {
        return NativeReminders.enabled(context) && NativeReminders.permitted(context) && channelAllowed(context)
            && hasShares(storedFunds(context))
            && FundProfitPolicy.withinReportWindow(now)
            && !FundProfitPolicy.dateKey(now).equals(prefs(context).getString("lastDate", ""));
    }

    static int retryCount(Context context) {
        return prefs(context).getInt("retryCount", 0);
    }

    static String owner(Context context) {
        return prefs(context).getString("owner", "");
    }

    static String revision(Context context) {
        return prefs(context).getString("revision", "");
    }

    static boolean stillCurrent(Context context, String owner, String revision, String date, long now) {
        return owner.equals(owner(context))
            && revision.equals(revision(context))
            && date.equals(FundProfitPolicy.dateKey(now))
            && FundProfitPolicy.withinReportWindow(now)
            && !date.equals(prefs(context).getString("lastDate", ""))
            && hasShares(storedFunds(context));
    }

    static boolean retryLater(Context context) {
        int count = retryCount(context) + 1;
        prefs(context).edit().putInt("retryCount", count).apply();
        if (!FundProfitPolicy.withinReportWindow(System.currentTimeMillis())) {
            prefs(context).edit().putString("error", "今日基金行情未在可推送时间内取得，未使用旧数据。").apply();
            return false;
        }
        if (count < 3) return true;
        notifyFailure(context);
        return false;
    }

    static void resetRetry(Context context) {
        prefs(context).edit().putInt("retryCount", 0).apply();
    }

    static void notifyReport(Context context, double profit, int included, int missing,
                             String firstTime, String lastTime) {
        String sign = profit > 0 ? "+" : "";
        String title = String.format(java.util.Locale.ROOT, "今日基金盘中估算 %s¥%.2f", sign, profit);
        String range = firstTime == null || firstTime.isEmpty() ? "" : lastTime == null || lastTime.equals(firstTime)
            ? " · 行情 " + firstTime : " · 行情 " + firstTime + "–" + lastTime;
        String body = "已纳入 " + included + " 只基金" + range;
        if (missing > 0) body += "；另有 " + missing + " 只暂未纳入";
        notifyDaily(context, title, body, FundProfitPolicy.dateKey(System.currentTimeMillis()));
    }

    private static void notifyFailure(Context context) {
        notifyDaily(context, "今日基金盈亏暂未获取", "网络或基金估值暂时不可用，未使用旧数据。",
            FundProfitPolicy.dateKey(System.currentTimeMillis()));
    }

    private static void notifyDaily(Context context, String title, String body, String date) {
        if (date.equals(prefs(context).getString("lastDate", ""))) return;
        Intent intent = new Intent(context, MainActivity.class)
            .setAction("cc.qiyeonline.workbench.NOTIFICATION_funds")
            .putExtra("widgetPage", "funds")
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(context, 4, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        int icon = context.getResources().getIdentifier("notification_icon", "drawable", context.getPackageName());
        Notification notification = new Notification.Builder(context, CHANNEL)
            .setSmallIcon(icon)
            .setColor(Color.rgb(4, 117, 111))
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .build();
        notifications(context).notify(NOTIFICATION_TAG, 1, notification);
        prefs(context).edit().putString("lastDate", date).remove("error").commit();
    }

    private static void cancelScheduled(Context context) {
        context.getSystemService(AlarmManager.class).cancel(alarmIntent(context));
        ((JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE)).cancel(JOB_ID);
        prefs(context).edit().putLong("nextAt", 0).apply();
    }

    static synchronized JSONObject state(Context context) throws Exception {
        channel(context);
        JSONArray funds = storedFunds(context);
        return new JSONObject()
            .put("supported", true)
            .put("count", funds.length())
            .put("nextAt", prefs(context).getLong("nextAt", 0))
            .put("lastDate", prefs(context).getString("lastDate", ""))
            .put("lastUpdatedAt", prefs(context).getLong("updatedAt", 0))
            .put("error", prefs(context).getString("error", ""));
    }
}
