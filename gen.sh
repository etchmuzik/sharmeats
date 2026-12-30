# usage: gen.sh "sha surface" ...   writes the workflow
{ cat <<'H'
name: tmp dashboard release
on:
  push:
    branches: [deploy/dashboard-release]
permissions:
  contents: write
jobs:
  build:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    strategy:
      fail-fast: false
      matrix:
        include:
H
for x in "$@"; do set -- $x; echo "          - { sha: $1, surface: $2 }"; done
cat <<'T'
    steps:
      - uses: actions/checkout@v5
        with: { path: ask }
      - uses: actions/checkout@v5
        with: { ref: "${{ matrix.sha }}", path: src, fetch-depth: 0 }
      - uses: actions/setup-node@v5
        with: { node-version-file: src/.nvmrc, cache: npm, cache-dependency-path: "src/apps/${{ matrix.surface }}-web/package-lock.json" }
      - name: Build
        working-directory: src/apps/${{ matrix.surface }}-web
        env:
          NEXT_PUBLIC_SUPABASE_URL: https://ilqpsebcfbaoaogimhud.supabase.co
        run: |
          git merge-base --is-ancestor HEAD origin/main
          export NEXT_PUBLIC_SUPABASE_ANON_KEY="$(cat ../../../ask/anon.txt)"
          npm ci --no-audit --no-fund
          bash scripts/build-hostinger.sh
          test "$(node -p "require('./out/version.json').commit")" = "${{ matrix.sha }}"
          test "$(node -p "require('./out/version.json').dirty")" = false
          grep -rqF "$NEXT_PUBLIC_SUPABASE_URL" out/_next
          mkdir /tmp/o && cd out && zip -qr "/tmp/o/${{ matrix.surface }}.zip" .
      - name: Hand over
        run: |
          name="${{ matrix.surface }}-$(echo ${{ matrix.sha }} | cut -c1-7)"
          cd /tmp/o && git init -q -b tmp && git add -A
          git -c user.name=ci -c user.email=ci@example.invalid commit -qm "Temporary build $name"
          git push -q -f "https://x-access-token:${{ github.token }}@github.com/${{ github.repository }}" "tmp:deploy/$name"
T
} > .github/workflows/tmp-dashboard-release.yml
