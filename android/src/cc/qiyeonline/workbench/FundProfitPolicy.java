package cc.qiyeonline.workbench;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;

final class FundProfitPolicy {
    static final ZoneId BEIJING = ZoneId.of("Asia/Shanghai");
    static final LocalTime REPORT_TIME = LocalTime.of(14, 40);
    static final LocalTime REPORT_END = LocalTime.of(15, 30);
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("yyyy-MM-dd");
    private static final DateTimeFormatter MINUTE = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");
    private static final DateTimeFormatter SECOND = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    private FundProfitPolicy() {}

    static ZonedDateTime beijing(long now) {
        return java.time.Instant.ofEpochMilli(now).atZone(BEIJING);
    }

    static String dateKey(long now) {
        return beijing(now).toLocalDate().format(DATE);
    }

    static long nextDaily(long now) {
        ZonedDateTime current = beijing(now);
        ZonedDateTime next = current.toLocalDate().atTime(REPORT_TIME).atZone(BEIJING);
        if (next.toInstant().toEpochMilli() <= now) {
            next = next.plusDays(1);
        }
        return next.toInstant().toEpochMilli();
    }

    static boolean weekend(long now) {
        DayOfWeek day = beijing(now).getDayOfWeek();
        return day == DayOfWeek.SATURDAY || day == DayOfWeek.SUNDAY;
    }

    static boolean withinReportWindow(long now) {
        ZonedDateTime value = beijing(now);
        LocalTime time = value.toLocalTime();
        return !time.isBefore(REPORT_TIME) && time.isBefore(REPORT_END);
    }

    static boolean validEstimateTime(String value, long now) {
        LocalDateTime parsed;
        try {
            parsed = LocalDateTime.parse(value, SECOND);
        } catch (DateTimeParseException first) {
            try {
                parsed = LocalDateTime.parse(value, MINUTE);
            } catch (DateTimeParseException second) {
                return false;
            }
        }
        ZonedDateTime estimate = parsed.atZone(BEIJING);
        return estimate.toLocalDate().equals(beijing(now).toLocalDate())
            && !estimate.toInstant().isAfter(java.time.Instant.ofEpochMilli(now));
    }

    static boolean validNavDate(String value, long now) {
        try {
            LocalDate date = LocalDate.parse(value, DATE);
            return date.isBefore(beijing(now).toLocalDate());
        } catch (DateTimeParseException error) {
            return false;
        }
    }

    static double quoteProfit(boolean available, double shares, double nav, double estimate,
                              String navDate, String estimateTime, long now) {
        if (!available || !positive(shares) || !positive(nav) || !positive(estimate)
            || !validNavDate(navDate, now) || !validEstimateTime(estimateTime, now)) {
            return Double.NaN;
        }
        double profit = shares * (estimate - nav);
        return Double.isFinite(profit) ? profit : Double.NaN;
    }

    private static boolean positive(double value) {
        return Double.isFinite(value) && value > 0;
    }
}
