#!/usr/bin/env bash
# Verify the shared document root actually applies the important redirects on
# each public host. A version.json check alone misses host-conditional rules.
set -euo pipefail

assert_redirect() {
  local url="$1" wanted_code="$2" wanted_location="$3"
  local result expected
  result=$(curl --silent --show-error --max-time 30 --retry 2 --output /dev/null \
    --write-out '%{http_code} %{redirect_url}' --header 'Cache-Control: no-cache' "$url")
  expected="$wanted_code $wanted_location"
  if [[ "$result" != "$expected" ]]; then
    printf 'Unexpected redirect from %s: got "%s"; expected "%s"\n' \
      "$url" "$result" "$expected" >&2
    return 1
  fi
  printf 'OK %s → %s\n' "$url" "$result"
}

for host in sharmeats.online sharmeats.com www.sharmeats.com; do
  for locale in ar ru it de; do
    assert_redirect "https://$host/?lang=$locale" 301 "https://$host/$locale/"
  done
  assert_redirect "https://$host/go/ios/?lang=ar&from=order" 302 \
    'https://apps.apple.com/eg/app/sharm-eats/id6776864451'
done
# Old first-order links retain their attribution and localized route.
for prefix in '' ar/ ru/ it/ de/; do
  for host in sharmeats.online www.sharmeats.com; do
    query="utm_source=qr&utm_campaign=first_orders&utm_content=smoke"
    assert_redirect "https://$host/${prefix}order/?$query" 302 \
      "https://sharmeats.com/${prefix}order/?$query"
  done
done
assert_redirect 'https://sharmeats.online/?utm_source=ig&utm_medium=profile' 302 \
  'https://sharmeats.com/order/?utm_source=ig&utm_medium=profile'
for locale in ar ru it de; do
  for query in "lang=$locale&utm_source=ig" "utm_source=instagram&lang=$locale&utm_medium=profile"; do
    assert_redirect "https://sharmeats.online/?$query" 302 "https://sharmeats.com/$locale/order/?$query"
  done
done
assert_redirect 'https://sharmeats.online/?lang=en&utm_source=ig' 302 \
  'https://sharmeats.com/order/?lang=en&utm_source=ig'
# Short links per partner.
for host in sharmeats.online sharmeats.com; do
  for lang in en ar; do
    [[ $lang == ar ]] && prefix=ar/ || prefix=''
    assert_redirect "https://$host/${prefix}join/driver" 302 "https://$host/drive/?lang=$lang"
    assert_redirect "https://$host/${prefix}join/restaurant" 302 "https://merchant.sharmeats.online/signup/?lang=$lang"
    for kind in home-cook chef grocery shop pharmacy hotel-group meal-plan; do
      assert_redirect "https://$host/${prefix}join/$kind" 302 "https://$host/join/?lang=$lang&for=$kind"
    done
  done
done
# The .online www canonicalization remains the existing first hop.
assert_redirect 'https://www.sharmeats.online/?lang=ar' 301 \
  'https://sharmeats.online/?lang=ar'
