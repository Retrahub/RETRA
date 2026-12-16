// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title NYSession: New York exchange-session clock for on-chain use
/// @notice Turns a unix timestamp into New York local time (US daylight-saving rules) and calendar helpers.
/// US DST: from the second Sunday of March 02:00 local (07:00 UTC) to the first Sunday of November 02:00 local
/// (06:00 UTC). Valid for timestamps from 1970 on.
library NYSession {
    /// Days since 1970-01-01 for a civil (proleptic Gregorian) date, year >= 1970. (H. Hinnant's algorithm.)
    function daysFromCivil(uint256 y, uint256 m, uint256 d) internal pure returns (uint256) {
        if (m <= 2) y -= 1;
        uint256 era = y / 400;
        uint256 yoe = y - era * 400;
        uint256 mp = m > 2 ? m - 3 : m + 9;
        uint256 doy = (153 * mp + 2) / 5 + d - 1;
        uint256 doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        return era * 146097 + doe - 719468;
    }

    /// Civil year of a day number (days since 1970-01-01).
    function yearOf(uint256 dayNumber) internal pure returns (uint256 y) {
        uint256 z = dayNumber + 719468;
        uint256 era = z / 146097;
        uint256 doe = z - era * 146097;
        uint256 yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        uint256 doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        uint256 mp = (5 * doy + 2) / 153;
        y = yoe + era * 400;
        if (mp >= 10) y += 1; // January and February belong to the next civil year
    }

    /// 0 = Sunday ... 6 = Saturday.
    function weekday(uint256 dayNumber) internal pure returns (uint256) {
        return (dayNumber + 4) % 7;
    }

    function firstSundayOnOrAfter(uint256 dayNumber) internal pure returns (uint256) {
        return dayNumber + (7 - weekday(dayNumber)) % 7;
    }

    /// Whether US daylight-saving time is in effect at UTC timestamp t.
    function isDst(uint256 t) internal pure returns (bool) {
        uint256 y = yearOf(t / 1 days);
        uint256 start = firstSundayOnOrAfter(daysFromCivil(y, 3, 8)) * 1 days + 7 hours;
        uint256 end = firstSundayOnOrAfter(daysFromCivil(y, 11, 1)) * 1 days + 6 hours;
        return t >= start && t < end;
    }

    /// New York local time as a unix-like number of seconds (UTC minus 4 or 5 hours).
    function toNewYork(uint256 t) internal pure returns (uint256) {
        return t - (isDst(t) ? 4 hours : 5 hours);
    }
}
