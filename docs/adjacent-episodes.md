# Neighboring video lookup

The viewer requests two episodes on each side of the current episode.
Previously each v3 neighbor restarted the metadata walk, decoding the same
Parquet rows four times. A shared scan now stops when all requested IDs have
been found. Named integer IDs let it skip parsing unrelated cameras.

Measured around episode 551 in a 562-episode v3 dataset, 431 metadata
columns, Core Ultra 9 275HX, Bun 1.4.0, hyparquet 1.25.0. The local byte-range
cache was warm. Bun CPU profiling attributed 20.8% of samples to Parquet list
assembly and 10.7% to the two largest metadata parser locations.

| Implementation                 | Median lookup time |
| ------------------------------ | -----------------: |
| Baseline `0390b82`             |          454.74 ms |
| Single metadata walk           |          128.36 ms |
| Also skip unrelated named rows |           91.37 ms |

This reduces time by 79.9% for this lookup. The four neighbors and their
segmented videos had identical serialized SHA-256 hashes. This measurement
excludes video decoding and browser rendering.

To repeat, serve a local v3 dataset with `bun scripts/serve-local-dataset.mjs /path/to/dataset`.
Run the following in each checkout, replacing the basename and episode number.
Use the same dataset path and URL for both hashes. The local server replaces
the in-process byte-range adapter used during profiling and is only accessed
during warmup on this single-metadata-file dataset.

```sh
DATASET_URL=http://localhost:8000 taskset -c 10-13 bun -e '
  import { getAdjacentEpisodesVideoInfo } from "./src/app/[org]/[dataset]/[episode]/fetch-data.ts";
  const times = [];
  let videos;
  console.log = () => {};
  for (let i=-3; i<15; i++) {
    const start = performance.now();
    videos = await getAdjacentEpisodesVideoInfo("local", "dataset", 551);
    if (i >= 0) times.push(performance.now()-start);
    if (videos.length !== 4) throw new Error("expected four neighbors");
  }
  console.error(times.sort((a,b)=>a-b)[7], new Bun.CryptoHasher("sha256").update(JSON.stringify(videos)).digest("hex"));
'
```
