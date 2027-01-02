package cc.qiyeonline.workbench;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.drawable.Icon;
import android.util.LruCache;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;
import java.io.ByteArrayOutputStream;
import org.json.JSONArray;
import org.json.JSONObject;

public final class WidgetWatchService extends RemoteViewsService {
    private static final LruCache<String, Icon> posters = new LruCache<>(60);

    // Keep the bytes in each row so the launcher doesn't need the parent RemoteViews bitmap table.
    private static Icon posterIcon(Context context, JSONObject row) {
        String key = WidgetImages.posterKey(row);
        if (key.isEmpty()) return null;
        Icon cached = posters.get(key);
        if (cached != null) return cached;
        Bitmap image = WidgetImages.poster(context, row);
        if (image == null) return null;
        try {
            // At most 480 KiB of artwork for the full 60-row collection.
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            for (int quality = 82; quality > 0; quality -= 20) {
                bytes.reset();
                if (!image.compress(Bitmap.CompressFormat.WEBP, quality, bytes)) return null;
                if (bytes.size() > 8192) continue;
                Icon icon = Icon.createWithData(bytes.toByteArray(), 0, bytes.size());
                posters.put(key, icon);
                return icon;
            }
            return null;
        } finally { image.recycle(); }
    }

    static RemoteViews.RemoteCollectionItems collection(Context context, JSONArray rows, String today) {
        RemoteViews.RemoteCollectionItems.Builder items = new RemoteViews.RemoteCollectionItems.Builder()
            .setViewTypeCount(1).setHasStableIds(true);
        if (rows.length() == 0) return items.build();
        // Scroll one column so the launcher never recycles one show's ImageView for another.
        RemoteViews column = new RemoteViews(context.getPackageName(), R.layout.widget_watch_rows);
        column.removeAllViews(R.id.widget_watch_rows);
        for (int i = 0; i < rows.length(); i++)
            column.addView(R.id.widget_watch_rows, rowView(context, rows.optJSONObject(i), today));
        column.setOnClickFillInIntent(R.id.widget_watch_rows, new Intent());
        items.addItem(0L, column);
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
        Icon poster = posterIcon(context, row);
        view.setViewVisibility(R.id.widget_row_poster, poster == null ? View.GONE : View.VISIBLE);
        view.setViewVisibility(R.id.widget_row_placeholder, poster == null ? View.VISIBLE : View.GONE);
        if (poster == null) view.setImageViewResource(R.id.widget_row_poster, 0);
        else view.setImageViewIcon(R.id.widget_row_poster, poster);
        view.setTextViewText(R.id.widget_row_placeholder, title.isEmpty() ? "剧" : title.substring(0, 1));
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
                if (row == null) return null;
                RemoteViews view = rowView(WidgetWatchService.this, row, today);
                view.setOnClickFillInIntent(R.id.widget_row, new Intent());
                return view;
            }
            @Override public RemoteViews getLoadingView() { return null; }
            @Override public int getViewTypeCount() { return 1; }
            @Override public long getItemId(int position) { JSONObject row = rows.optJSONObject(position); return row == null ? position : row.optString("id").hashCode(); }
            @Override public boolean hasStableIds() { return true; }
        };
    }
}
