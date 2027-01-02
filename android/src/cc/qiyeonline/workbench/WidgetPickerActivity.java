package cc.qiyeonline.workbench;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.Window;
import android.view.WindowManager;
import android.widget.ImageButton;
import android.widget.TextView;

abstract class WidgetPickerActivity extends Activity {
    int accent, ink, muted, surface, width;

    int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    GradientDrawable rounded(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color); shape.setCornerRadius(dp(radius));
        return shape;
    }

    void stylePanel(int panelId, String theme, int contentHeight) {
        Configuration screen = getResources().getConfiguration();
        width = Math.min(480, screen.screenWidthDp - 24);
        Window window = getWindow();
        window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        WindowManager.LayoutParams params = window.getAttributes();
        params.gravity = screen.screenWidthDp >= 560 ? Gravity.CENTER : Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        params.y = screen.screenWidthDp >= 560 ? 0 : dp(12);
        params.width = dp(width);
        params.height = contentHeight == 0 ? WindowManager.LayoutParams.WRAP_CONTENT : dp(Math.min(screen.screenHeightDp * 84 / 100, Math.round(contentHeight * Math.max(1f, screen.fontScale))));
        window.setAttributes(params);
        window.setDimAmount(.42f);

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
        findViewById(panelId).setBackground(rounded(dark ? 0xff282a30 : 0xfff4f6f7, 24));
        ((TextView)findViewById(R.id.picker_title)).setTextColor(ink);
        ImageButton close = findViewById(R.id.picker_close);
        close.setColorFilter(ink);
        close.setBackground(new RippleDrawable(ColorStateList.valueOf(0x24000000), rounded(surface, 22), null));
        close.setOnClickListener(v -> finish());
        setFinishOnTouchOutside(true);
    }
}
