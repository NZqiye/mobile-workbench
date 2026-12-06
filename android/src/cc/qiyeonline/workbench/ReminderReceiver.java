package cc.qiyeonline.workbench;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class ReminderReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (FundProfitNotifications.ACTION_ALARM.equals(intent.getAction())) FundProfitNotifications.onAlarm(context);
        else { NativeReminders.refresh(context); FundProfitNotifications.schedule(context); }
        WorkbenchWidgets.updateAll(context);
    }
}
