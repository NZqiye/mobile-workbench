package cc.qiyeonline.workbench;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Build;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;
import org.json.JSONArray;
import org.json.JSONObject;

public final class WidgetWatchService extends RemoteViewsService {
    static RemoteViews.RemoteCollectionItems collection(Context context, JSONArray rows, String today) {
        RemoteViews.RemoteCollectionItems.Builder items = new RemoteViews.RemoteCollectionItems.Builder()
            .setViewTypeCount(1).setHasStableIds(true);
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            items.addItem(row.optString("id").hashCode(), rowView(context, row, today));
        }
        return items.build();
    }

    private static RemoteViews rowView(Context context, JSONObject row, String today) {
        RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.widget_watch_row);
        String title = row.optString("title"), season = row.optString("season", "1"), episodes = row.optString("episodes");
        view.setTextViewText(R.id.widget_row_title, title);
        view.setTextViewText(R.id.widget_row_meta, "第 " + season + " 季" + (episodes.isEmpty() ? " · 集数待定" : " · " + episodes + " 集") + (row.optString("time").isEmpty() ? "" : " · " + row.optString("time")));
        long remaining = WidgetPolicy.remaining(row.optString("date"), today);
        view.setTextViewText(R.id.widget_row_countdown, remaining == 0 ? "今天" : remaining + " 天");
        view.setTextColor(R.id.widget_row_countdown, remaining == 0 ? 0xFF683305 : 0xFF473C65);
        Bitmap poster = WidgetImages.poster(context, row);
        // Keep artwork out of the binder payload when sending the entire list to the launcher.
        if (poster != null && Build.VERSION.SDK_INT >= 31) poster = poster.asShared();
        view.setViewVisibility(R.id.widget_row_poster, poster == null ? View.GONE : View.VISIBLE);
        view.setViewVisibility(R.id.widget_row_placeholder, poster == null ? View.VISIBLE : View.GONE);
        if (poster == null) view.setImageViewResource(R.id.widget_row_poster, 0);
        else view.setImageViewBitmap(R.id.widget_row_poster, poster);
        view.setTextViewText(R.id.widget_row_placeholder, title.isEmpty() ? "剧" : title.substring(0, 1));
        view.setOnClickFillInIntent(R.id.widget_row, new Intent());
        return view;
    }

    @Override public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new RemoteViewsFactory() {
            private JSONArray rows = new JSONArray();
            private String today;
            @Override public void onCreate() { onDataSetChanged(); }
            @Override public void onDataSetChanged() {
                today = WorkbenchWidgets.today();
                rows = WorkbenchWidgets.upcoming(WorkbenchWidgets.read(WidgetWatchService.this), today);
                WidgetImages.refresh(WidgetWatchService.this);
            }
            @Override public void onDestroy() { rows = new JSONArray(); }
            @Override public int getCount() { return rows.length(); }
            @Override public RemoteViews getViewAt(int position) {
                JSONObject row = rows.optJSONObject(position);
                return row == null ? null : rowView(WidgetWatchService.this, row, today);
            }
            @Override public RemoteViews getLoadingView() { return null; }
            @Override public int getViewTypeCount() { return 1; }
            @Override public long getItemId(int position) { JSONObject row = rows.optJSONObject(position); return row == null ? position : row.optString("id").hashCode(); }
            @Override public boolean hasStableIds() { return true; }
        };
    }
}
