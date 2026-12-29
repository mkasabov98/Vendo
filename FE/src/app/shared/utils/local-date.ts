// The calendar date the user picked, as YYYY-MM-DD, in the browser's own time zone.
//
// Not d.toISOString().slice(0, 10): that converts to UTC first, so east of UTC a date picked at local
// midnight (date pickers, "start of this year") becomes the day before. The API's date filters compare
// calendar dates, so they must get the date the user saw.
export function localIsoDate(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
