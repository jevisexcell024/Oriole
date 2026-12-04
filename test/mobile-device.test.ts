import { describe, expect, it } from "vitest";
import { isMobileUserAgent, MOBILE_EXAM_BLOCKED_MESSAGE, ORIOLE_MOBILE_UA_TOKEN } from "../shared/mobileDevice";

// Real browser descriptions. Exams are refused from phones and tablets and allowed from computers.
const PHONES_AND_TABLETS = {
  "iPhone Safari": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  "Android Chrome": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
  "Android tablet": "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "iPad (older Safari)": "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1",
  "Android app webview": "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36",
  "the Oriole phone app": `Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0.0.0 ${ORIOLE_MOBILE_UA_TOKEN}/1.0`,
  "Windows Phone": "Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) AppleWebKit/537.36 Mobile Safari/537.36 Edge/15.15254",
};
const COMPUTERS = {
  "Windows Chrome": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "Windows Edge": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
  "Mac Safari": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  "Linux Firefox": "Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0",
  "the Oriole Exam Browser": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) OrioleExamBrowser/1.0 Chrome/126.0.0.0 Electron/31.0.0 Safari/537.36",
};

describe("isMobileUserAgent", () => {
  for (const [name, ua] of Object.entries(PHONES_AND_TABLETS)) {
    it(`treats ${name} as a phone or tablet`, () => expect(isMobileUserAgent(ua)).toBe(true));
  }
  for (const [name, ua] of Object.entries(COMPUTERS)) {
    it(`treats ${name} as a computer`, () => expect(isMobileUserAgent(ua)).toBe(false));
  }
  it("treats a missing or empty description as a computer (some tools send none)", () => {
    expect(isMobileUserAgent(undefined)).toBe(false);
    expect(isMobileUserAgent(null)).toBe(false);
    expect(isMobileUserAgent("")).toBe(false);
  });
  it("has a message that says what to do", () => {
    expect(MOBILE_EXAM_BLOCKED_MESSAGE).toMatch(/computer/i);
  });
});
