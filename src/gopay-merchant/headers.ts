/**
 * The browser header set the GoPay Merchant portal sends; the API refuses requests that
 * do not look like the portal. Captured from Chrome 159 on macOS.
 */
export const authHeaders = (
  uniqueId: string,
  token?: string,
): Record<string, string> => ({
  accept: "application/json, text/plain, */*",
  "accept-language": "id",
  "authentication-type": "go-id",
  authorization: token ? `Bearer ${token}` : "Bearer",
  "content-type": "application/json",
  dnt: "1",
  "gojek-country-code": "ID",
  "gojek-timezone": "Asia/Jakarta",
  origin: "https://portal.gofoodmerchant.co.id",
  priority: "u=1, i",
  referer: "https://portal.gofoodmerchant.co.id/",
  "sec-ch-ua": '"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"macOS"',
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "cross-site",
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
  "x-appid": "go-biz-web-dashboard",
  "x-appversion": "platform-v3.133.0-d6701fe1",
  "x-deviceos": "Web",
  "x-phonemake": "OS X 10.15.7 64-bit",
  "x-phonemodel": "Chrome 159.0.0.0 on OS X 10.15.7 64-bit",
  "x-platform": "Web",
  "x-uniqueid": uniqueId,
  "x-user-locale": "en-US",
  "x-user-type": "merchant",
});
