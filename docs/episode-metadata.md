# v3 episode metadata

The viewer reads indices, tasks and camera segments from the episode Parquet
files. It never uses their per-feature `stats/` lists. On a 562-episode v3
dataset with 431 metadata columns, Bun's CPU profiler attributed 20.8% of
adjacent lookup samples to list assembly and another 10.7% to row assembly.
Filtering statistics before decoding keeps all other fields, including
numeric fallback keys. Using explicit column names instead would have raised
range requests from 4 to 23 on this fixture.

Median milliseconds on a Core Ultra 9 275HX, Bun 1.4.0, hyparquet 1.25.0,
three warmups and 15 measured calls per process with cached byte ranges.
The baseline was `0390b82`. All three JSON output hashes matched.

| Workload                              | Before |  After | Reduction |
| ------------------------------------- | -----: | -----: | --------: |
| Four neighboring episodes around 551  | 454.74 |  21.25 |     95.3% |
| All episode lengths                   | 123.64 |   7.53 |     93.9% |
| Load episode 551 including frame data | 726.53 | 498.91 |     31.3% |

Adjacent lookup read 3,553,588 bytes before and 597,126 after in four GETs
each, including the initial dataset info. Full episode loading still decodes
frame data from one 201,397-row group. These are local loader timings,
excluding network latency, rendering and video playback.

## Reproduction

Run this in each checkout with the same local v3 dataset, selecting an
interior episode. The fetch adapter serves local byte ranges. Each operation
runs in a fresh process. Add `--cpu-prof-md` to Bun for a separate profile.

```sh
export DATA=/path/to/dataset EP=551
for OP in adjacent lengths episode; do
  OP="$OP" taskset -c 10-13 bun -e '
    import {getAdjacentEpisodesVideoInfo, getEpisodeData, loadAllEpisodeLengthsV3}
      from "./src/app/[org]/[dataset]/[episode]/fetch-data.ts";
    const {DATA, EP, OP} = process.env;
    console.log = console.time = console.timeEnd = () => {};
    globalThis.fetch = async (url, init) => {
      const file = Bun.file(DATA + "/" + url.split("/resolve/main/")[1]);
      if (!(await file.exists())) return new Response(null, {status: 404});
      if (init.method === "HEAD") return new Response(null, {headers: {"content-length": String(file.size)}});
      const range = new Headers(init.headers).get("range");
      const [lo,hi] = range?.slice(6).split("-").map(Number) ?? [0,file.size-1];
      return new Response(await file.slice(lo,hi+1).arrayBuffer(), {status: range ? 206 : 200});
    };
    const times = [];
    let result;
    for (let i=-3; i<15; i++) {
      const start = performance.now();
      result = OP === "adjacent" ? await getAdjacentEpisodesVideoInfo("org","data",+EP)
        : OP === "lengths" ? await loadAllEpisodeLengthsV3("org/data","v3.0",30)
        : await getEpisodeData("org","data",+EP);
      if (!result || result.length === 0) throw Error("missing data");
      if (i >= 0) times.push(performance.now()-start);
    }
    console.error(OP, times.sort((a,b)=>a-b)[7], new Bun.CryptoHasher("sha256").update(JSON.stringify(result)).digest("hex"));
  '
done
```

The tiny regression fixture is synthetic. To regenerate it with PyArrow:

```py
import pyarrow as pa, pyarrow.parquet as pq
table = pa.table({"episode_index": [42], "tasks": [["fold"]], "videos/front/chunk_index": [7],
                  "stats/action/mean": [[1.0, 2.0]], "0": [13]})
pq.write_table(table, "src/utils/__tests__/episode.parquet", store_schema=False,
               compression=None, write_statistics=False, use_dictionary=False)
```
