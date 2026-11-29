package com.lightningmcqueen.driver;

import java.text.NumberFormat;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Locale;

/** Formatting and arithmetic shared by the screens; plain Java so it's unit tested. */
final class Points {

    private Points() {
    }

    static String format(long points) {
        return NumberFormat.getIntegerInstance(Locale.US).format(points) + " pts";
    }

    static String number(long points) {
        return NumberFormat.getIntegerInstance(Locale.US).format(points);
    }

    static String signed(long points) {
        return (points > 0 ? "+" : "") + format(points);
    }

    static String dollars(double amount) {
        return NumberFormat.getCurrencyInstance(Locale.US).format(amount);
    }

    /** How many more points an item needs; 0 when the balance covers it. */
    static long shortfall(long cost, long balance) {
        return Math.max(0, cost - balance);
    }

    /** Matches the website's stock wording; null means the sponsor doesn't track stock. */
    static String stockLabel(Integer stock) {
        if (stock == null) return "Stock not set";
        if (stock <= 0) return "Out of stock";
        return stock + " in stock";
    }

    /** The largest power-of-two downscale that keeps both sides at least target pixels. */
    static int sampleSize(int width, int height, int target) {
        int sample = 1;
        while (width / (sample * 2) >= target && height / (sample * 2) >= target) sample *= 2;
        return sample;
    }

    /** One line for a shipping address, skipping blank parts. */
    static String addressLine(String... parts) {
        StringBuilder line = new StringBuilder();
        for (String part : parts) {
            if (part == null || part.trim().isEmpty()) continue;
            if (line.length() > 0) line.append(", ");
            line.append(part.trim());
        }
        return line.toString();
    }

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US);

    /** Same wording as the website's order status badges. */
    static String statusLabel(String status) {
        switch (status == null ? "" : status) {
            case "pending": return "Pending";
            case "shipped": return "Shipped";
            case "delivered": return "Delivered";
            case "canceled": return "Canceled";
            default: return status == null ? "" : status;
        }
    }

    /** An order's timestamp (ISO 8601) as a calendar day in the given zone, e.g. "Nov 4, 2026". */
    static String orderDate(String isoTimestamp, ZoneId zone) {
        try {
            return DAY.format(Instant.parse(isoTimestamp).atZone(zone));
        } catch (DateTimeParseException | NullPointerException unparseable) {
            return "";
        }
    }

    /** Matches the website's Delivery column (story 24839). */
    static String deliveryLabel(String status, String estimatedDelivery) {
        if ("delivered".equals(status)) return "Delivered";
        if ("canceled".equals(status) || estimatedDelivery == null || estimatedDelivery.isEmpty()) return "";
        try {
            return "Arrives by " + DAY.format(LocalDate.parse(estimatedDelivery));
        } catch (DateTimeParseException unparseable) {
            return "";
        }
    }

    /** Same wording as the website's driver notification banners. */
    static String notificationText(String type, String sponsorName, String reason) {
        String why = reason == null || reason.trim().isEmpty() ? "" : reason.trim();
        switch (type == null ? "" : type) {
            case "application_approved":
                return "Your application to " + sponsorName + " was approved.";
            case "application_rejected":
                return "Your application to " + sponsorName + " was rejected." + (why.isEmpty() ? "" : " Reason: " + why);
            case "sponsor_dropped":
                return sponsorName + " has ended your sponsor affiliation." + (why.isEmpty() ? "" : " Reason: " + why);
            case "sponsor_suspended":
                return sponsorName + " suspended your account." + (why.isEmpty() ? "" : " Reason: " + why);
            case "order_placed":
                return "Order placed with " + sponsorName + "." + (why.isEmpty() ? "" : " " + why);
            default:
                return "Update from " + sponsorName + ".";
        }
    }

    /** True for notices that need the driver's attention, shown as warnings. */
    static boolean isWarning(String type) {
        return "application_rejected".equals(type) || "sponsor_dropped".equals(type) || "sponsor_suspended".equals(type);
    }

    /** A sponsor's point value, e.g. "$0.01 per point". */
    static String pointValue(double dollarsPerPoint) {
        if (dollarsPerPoint <= 0) return "Point value not set";
        NumberFormat money = NumberFormat.getCurrencyInstance(Locale.US);
        money.setMaximumFractionDigits(4);
        return money.format(dollarsPerPoint) + " per point";
    }

    /** What the Sponsors screen shows for the driver's latest application with a sponsor. */
    static String applicationLabel(String status) {
        switch (status == null ? "" : status) {
            case "approved": return "Member";
            case "pending": return "Application pending";
            case "rejected": return "Application rejected";
            case "withdrawn": return "Application withdrawn";
            default: return "";
        }
    }
}
