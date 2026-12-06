// Tests for destination-number parsing and the country allowlist.
// Run: deno test supabase/functions/send-sms-hook/
import { assertEquals } from "jsr:@std/assert@1";
import { DEFAULT_ALLOWED_COUNTRIES, isAllowedCountry, parseCountryList, toWhatsAppNumber } from "./phone.ts";

Deno.test("toWhatsAppNumber accepts an Egyptian mobile in international form", () => {
  // Supabase Auth hands the hook international numbers (digits, no +); local forms
  // like 010… are converted by the app before the number reaches Supabase.
  for (const input of ["+201001234567", "201001234567", "+20 100 123 4567", "00201001234567"]) {
    assertEquals(toWhatsAppNumber(input), "201001234567", input);
  }
});

Deno.test("toWhatsAppNumber accepts international numbers in E.164 or 00 form", () => {
  assertEquals(toWhatsAppNumber("+44 7700 900123"), "447700900123");
  assertEquals(toWhatsAppNumber("0049 151 23456789"), "4915123456789");
  assertEquals(toWhatsAppNumber("+7 (912) 345-67-89"), "79123456789");
  assertEquals(toWhatsAppNumber("12025550123"), "12025550123");
});

Deno.test("toWhatsAppNumber rejects malformed and local-form numbers", () => {
  for (
    const input of ["", "abc", "+1234567", "+1234567890123456", "+0123456789", "0123", "07700 900123", "01001234567"]
  ) {
    assertEquals(toWhatsAppNumber(input), null, input);
  }
});

Deno.test("an Egyptian number must be a full mobile, not a landline or a short number", () => {
  // "+20 0100…" keeps its trunk 0 so it can't map to a second account; the app strips it.
  for (const input of ["+20223456789", "+2010012345", "+201312345678", "002023456789", "+2001001234567"]) {
    assertEquals(toWhatsAppNumber(input), null, input);
  }
});

Deno.test("isAllowedCountry matches by calling-code prefix", () => {
  const allowed = ["20", "44", "7"];
  assertEquals(isAllowedCountry("201001234567", allowed), true);
  assertEquals(isAllowedCountry("447700900123", allowed), true);
  assertEquals(isAllowedCountry("79123456789", allowed), true);
  assertEquals(isAllowedCountry("4915123456789", allowed), false);
  assertEquals(isAllowedCountry("12025550123", allowed), false);
});

Deno.test("the default allowlist covers Egypt and Sharm's main tourist markets", () => {
  for (const code of ["20", "44", "49", "39", "7", "48", "380"]) {
    assertEquals(DEFAULT_ALLOWED_COUNTRIES.includes(code), true, code);
  }
});

Deno.test("parseCountryList reads comma-separated calling codes and rejects junk", () => {
  assertEquals(parseCountryList(undefined), DEFAULT_ALLOWED_COUNTRIES);
  assertEquals(parseCountryList("  "), DEFAULT_ALLOWED_COUNTRIES);
  assertEquals(parseCountryList("20, 44,+49"), ["20", "44", "49"]);
  assertEquals(parseCountryList("20,UK"), null);
  assertEquals(parseCountryList("20,1234"), null);
  assertEquals(parseCountryList("20,,44"), null);
  // A one-digit entry would match every code starting with that digit; only +1 and +7 exist.
  assertEquals(parseCountryList("2"), null);
  assertEquals(parseCountryList("9,44"), null);
  assertEquals(parseCountryList("1,7"), ["1", "7"]);
});
