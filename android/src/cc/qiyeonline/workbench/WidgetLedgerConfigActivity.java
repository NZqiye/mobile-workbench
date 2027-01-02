package cc.qiyeonline.workbench;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.RippleDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.time.YearMonth;

public final class WidgetLedgerConfigActivity extends WidgetPickerActivity {
    private int id, year;
    private String selected;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        AppWidgetProviderInfo info = AppWidgetManager.getInstance(this).getAppWidgetInfo(id);
        if (info == null || !new ComponentName(this, WorkbenchWidgets.Ledger.class).equals(info.provider)) { finish(); return; }
        selected = WorkbenchWidgets.ledgerPeriod(this, id);
        String month = WidgetPolicy.ledgerMonth(selected) ? selected : WorkbenchWidgets.today().substring(0, 7);
        year = state == null ? YearMonth.parse(month).getYear() : state.getInt("year");

        setContentView(R.layout.widget_ledger_picker);
        stylePanel(R.id.ledger_picker, WorkbenchWidgets.read(this).optString("theme"), 0);
        ((TextView)findViewById(R.id.ledger_hint)).setTextColor(muted);
        ((TextView)findViewById(R.id.ledger_year)).setTextColor(ink);
        LinearLayout shortcuts = findViewById(R.id.ledger_shortcuts);
        choice(shortcuts, "本月", "month");
        choice(shortcuts, "今年", "year");
        for (int button : new int[] { R.id.ledger_previous, R.id.ledger_next }) {
            ImageButton arrow = findViewById(button);
            arrow.setColorFilter(accent);
            arrow.setBackground(new RippleDrawable(ColorStateList.valueOf(0x24000000), rounded(surface, 24), null));
            arrow.setOnClickListener(v -> { year += button == R.id.ledger_next ? 1 : -1; showMonths(); });
        }
        showMonths();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putInt("year", year);
    }

    private void showMonths() {
        ((TextView)findViewById(R.id.ledger_year)).setText(year + " 年");
        findViewById(R.id.ledger_previous).setEnabled(year > 1900);
        findViewById(R.id.ledger_next).setEnabled(year < 9999);
        LinearLayout months = findViewById(R.id.ledger_months);
        months.removeAllViews();
        int columns = width < 300 && getResources().getConfiguration().fontScale > 1.3f ? 3 : 4;
        for (int start = 1; start <= 12; start += columns) {
            LinearLayout row = new LinearLayout(this);
            months.addView(row, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            for (int i = start; i < start + columns; i++) choice(row, i + "月", YearMonth.of(year, i).toString());
        }
    }

    private void choice(LinearLayout row, String label, String period) {
        boolean checked = period.equals(selected);
        Button button = new Button(this);
        button.setText(label);
        button.setTextSize(15);
        button.setSelected(checked);
        button.setTypeface(null, checked ? Typeface.BOLD : Typeface.NORMAL);
        button.setGravity(Gravity.CENTER);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setMinHeight(dp(48));
        button.setPadding(0, dp(8), 0, dp(8));
        button.setStateListAnimator(null);
        button.setTextColor(checked ? surface : ink);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x24000000), rounded(checked ? accent : surface, 14), null));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1);
        params.setMargins(dp(4), dp(4), dp(4), dp(4));
        row.addView(button, params);
        button.setOnClickListener(v -> {
            getSharedPreferences(WorkbenchWidgets.PREFS, MODE_PRIVATE).edit()
                .putString("ledger-period:" + id, period).remove("ledger-year:" + id).apply();
            new WorkbenchWidgets.Ledger().onUpdate(this, AppWidgetManager.getInstance(this), new int[]{id});
            finish();
        });
    }
}
