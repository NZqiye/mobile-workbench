package cc.qiyeonline.workbench;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Bundle;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

public final class WidgetAssetConfigActivity extends Activity {
    private final ArrayList<JSONObject> choices = new ArrayList<>();
    private JSONObject snapshot;
    private String selected;
    private int accent, ink, muted, surface, width;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state); setResult(RESULT_CANCELED);
        int id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        AppWidgetProviderInfo info = AppWidgetManager.getInstance(this).getAppWidgetInfo(id);
        if (info == null || !getPackageName().equals(info.provider.getPackageName()) || !WorkbenchWidgets.Assets.class.getName().equals(info.provider.getClassName())) { finish(); return; }
        snapshot = WorkbenchWidgets.read(this);
        JSONArray assets = snapshot.optJSONArray("assetDetails");
        int count = assets == null ? 0 : assets.length();
        selected = getSharedPreferences(WorkbenchWidgets.PREFS, MODE_PRIVATE).getString("asset:" + id, "");
        if (selected.isEmpty() && count > 0) selected = assets.optJSONObject(0).optString("id");

        setContentView(R.layout.widget_asset_picker);
        setFinishOnTouchOutside(true);
        stylePanel(count);
        findViewById(R.id.picker_close).setOnClickListener(v -> finish());
        EditText search = findViewById(R.id.asset_search);
        ListView list = findViewById(R.id.asset_choices);
        AssetAdapter adapter = new AssetAdapter();
        list.setEmptyView(findViewById(R.id.asset_empty));
        list.setAdapter(adapter);
        adapter.filter("");
        search.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            public void onTextChanged(CharSequence s, int start, int before, int count) {}
            public void afterTextChanged(Editable s) { adapter.filter(s.toString().trim().toLowerCase(Locale.ROOT)); list.setSelection(0); }
        });
        list.setOnItemClickListener((parent, view, position, itemId) -> {
            String key = adapter.getItem(position).optString("id", "summary");
            getSharedPreferences(WorkbenchWidgets.PREFS, MODE_PRIVATE).edit().putString("asset:" + id, key).apply();
            new WorkbenchWidgets.Assets().onUpdate(this, AppWidgetManager.getInstance(this), new int[]{id});
            setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id));
            finish();
        });
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color); shape.setCornerRadius(dp(radius));
        return shape;
    }

    private void stylePanel(int count) {
        Configuration screen = getResources().getConfiguration();
        width = Math.min(480, screen.screenWidthDp - 24);
        Window window = getWindow();
        window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        WindowManager.LayoutParams params = window.getAttributes();
        params.gravity = screen.screenWidthDp >= 560 ? Gravity.CENTER : Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        params.y = screen.screenWidthDp >= 560 ? 0 : dp(12);
        params.width = dp(width);
        int contentHeight = count == 0 ? 172 : Math.min(740, 146 + (count + 1) * 72);
        params.height = dp(Math.min(screen.screenHeightDp * 84 / 100, Math.round(contentHeight * Math.max(1f, screen.fontScale))));
        window.setAttributes(params);
        window.setDimAmount(.42f);

        String theme = snapshot.optString("theme");
        boolean dark = "bw".equals(theme) || theme.isEmpty() && (screen.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        switch (theme) {
            case "rmb": accent = 0xff9b2638; break;
            case "gold": accent = 0xff714709; break;
            case "ink": accent = 0xff63379a; break;
            case "blue": accent = 0xff174fa8; break;
            case "pine": accent = 0xff195f3a; break;
            case "moon": accent = 0xff365469; break;
            default: accent = dark ? 0xffb8caf2 : 0xff075e57;
        }
        ink = dark ? 0xfff4f4f5 : 0xff17212e;
        muted = dark ? 0xffc5c7ce : 0xff596676;
        surface = dark ? 0xff30323a : Color.WHITE;
        findViewById(R.id.asset_picker).setBackground(rounded(dark ? 0xff282a30 : 0xfff4f6f7, 24));
        ((TextView)findViewById(R.id.picker_title)).setTextColor(ink);
        ((TextView)findViewById(R.id.asset_empty)).setTextColor(muted);
        ImageButton close = findViewById(R.id.picker_close);
        close.setColorFilter(ink);
        close.setBackground(new RippleDrawable(ColorStateList.valueOf(0x24000000), rounded(surface, 22), null));
        EditText search = findViewById(R.id.asset_search);
        search.setBackground(rounded(surface, 14)); search.setTextColor(ink); search.setHintTextColor(muted);
        search.setCompoundDrawableTintList(ColorStateList.valueOf(muted));
        if (count == 0) search.setVisibility(View.GONE);
    }

    private final class AssetAdapter extends BaseAdapter {
        public int getCount() { return choices.size(); }
        public JSONObject getItem(int position) { return choices.get(position); }
        public long getItemId(int position) { return position; }

        void filter(String query) {
            choices.clear();
            if (query.isEmpty() || "资产总览".contains(query)) choices.add(snapshot);
            JSONArray assets = snapshot.optJSONArray("assetDetails");
            if (assets != null) for (int i = 0; i < assets.length(); i++) {
                JSONObject item = assets.optJSONObject(i);
                if (!item.optString("name").toLowerCase(Locale.ROOT).contains(query)) continue;
                if (query.isEmpty() && selected.equals(item.optString("id"))) choices.add(1, item);
                else choices.add(item);
            }
            notifyDataSetChanged();
        }

        public View getView(int position, View view, ViewGroup parent) {
            if (view == null) view = getLayoutInflater().inflate(R.layout.widget_asset_choice, parent, false);
            JSONObject item = getItem(position);
            boolean summary = item == snapshot, checked = selected.equals(item.optString("id", "summary"));
            int tint = (accent & 0x00ffffff) | 0x1c000000;
            GradientDrawable background = rounded(checked ? tint : surface, 15);
            if (checked) background.setStroke(dp(1), accent);
            view.setBackground(new RippleDrawable(ColorStateList.valueOf(tint), background, null));
            ImageView icon = view.findViewById(R.id.choice_icon);
            String path = item.optString("icon", "/assets-icons/thiings/home/box.webp");
            if (!path.equals(icon.getTag())) { icon.setImageBitmap(WidgetImages.icon(WidgetAssetConfigActivity.this, path)); icon.setTag(path); }
            TextView name = view.findViewById(R.id.choice_name), amount = view.findViewById(R.id.choice_amount);
            name.setText(summary ? "资产总览" : item.optString("name"));
            name.setTextColor(checked ? accent : ink);
            TextView count = view.findViewById(R.id.choice_count);
            count.setVisibility(summary ? View.VISIBLE : View.GONE);
            count.setTextColor(muted);
            if (summary) count.setText(snapshot.has("assetCount") ? snapshot.optInt("assetCount") + " 件在用物品" : "打开 App 同步资产");
            amount.setText(summary && !snapshot.has("assetCount") ? "—" : WorkbenchWidgets.currency(item.optDouble(summary ? "assetTotal" : "price", 0)));
            amount.setTextColor(checked ? accent : ink);
            LinearLayout details = view.findViewById(R.id.choice_details);
            boolean stack = width < 330 || getResources().getConfiguration().fontScale > 1.2f || amount.getPaint().measureText(amount.getText().toString()) > dp(width - 230);
            details.setOrientation(stack ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
            View label = view.findViewById(R.id.choice_label);
            label.setLayoutParams(new LinearLayout.LayoutParams(stack ? ViewGroup.LayoutParams.MATCH_PARENT : 0, ViewGroup.LayoutParams.WRAP_CONTENT, stack ? 0 : 1));
            ((LinearLayout.LayoutParams)amount.getLayoutParams()).setMarginStart(stack ? 0 : dp(6));
            ImageView mark = view.findViewById(R.id.choice_mark);
            mark.setVisibility(checked ? View.VISIBLE : View.INVISIBLE);
            mark.setBackground(rounded(accent, 10));
            mark.setColorFilter(surface);
            mark.setContentDescription("已选中");
            return view;
        }
    }
}
