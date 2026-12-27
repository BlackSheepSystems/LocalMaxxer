# maxxer

One Rust program that finds mixture-of-experts (MoE) models on Hugging Face, checks whether they fit your computer, downloads them, runs them, and serves them at one OpenAI-compatible address. Hosted models can sit behind the same address.

It does not contain an inference engine. It starts one of these as a separate program:

| Engine | Used for |
|---|---|
| LocalMaxxer's `lmx-engine` ([../engine](../engine)) | MoE models whose architecture and number formats it can read. Tried first |
| llama.cpp's `llama-server` | Everything else, and whenever the first one cannot load a model |

[Strata](https://github.com/niko1221/strata) and the LocalMaxxer app can be added as providers, so their models appear at the same address. Start them yourself.

## Build

You need [Rust](https://rustup.rs), and on Windows the C++ build tools from Visual Studio.

```powershell
cd maxxer
cargo build --release
.\target\release\maxxer.exe doctor
```

`doctor` shows your memory and which engines were found. If llama.cpp is missing, unpack a build from [its releases page](https://github.com/ggml-org/llama.cpp/releases) and put the folder on your PATH, or set `llama_server` in the settings file. An installed LocalMaxxer is found on Windows by itself.

## Use

| Command | What it does |
|---|---|
| `maxxer search qwen4` | Lists MoE models that should run on this computer |
| `maxxer plan owner/name` | Recommends a version and says why, without downloading it |
| `maxxer compare owner/a owner/b` | Shows what differs between models: features first, then size and speed |
| `maxxer pull owner/name` | Downloads the recommended version. `owner/name:Q4_K_M` picks one |
| `maxxer list` | Shows the models on this computer, including those in the Hugging Face cache |
| `maxxer serve` | Serves them at `http://127.0.0.1:8585/v1` |
| `maxxer block` | Blocks the engines from the internet with the Windows firewall. `--undo` removes it |
| `maxxer key` | Prints the key that programs need |
| `maxxer init` | Writes a [settings file](maxxer.example.toml) to edit |

Interrupted downloads continue where they stopped, and a file only gets its real name once its checksum is right.

## How it picks a version

The largest file that fits is often the wrong choice. `plan` and `pull` read the start of each version and weigh two things:

- **How much of each word's work stays on the graphics card.** Experts that wait in RAM are what slows a large MoE model down.
- **How much the numbers were rounded.** Below about 4 bits per number the answers usually suffer. Above about 5 bits the gain is usually small, while every word needs more data.

| Option | Picks |
|---|---|
| `--for balanced` (default) | The finest version that fits on the card at 4 bits or more. Otherwise the finest one from 4 to 5 bits |
| `--for speed` | The smallest version with at least 3 bits |
| `--for quality` | The finest version that runs well |

It prints its reasons and how a clear step up or down would compare. The bit limits are rules of thumb, not measurements of the model, so try two versions if it matters.

## Features, not just speed

Versions of one model nearly always have the same features and differ only in rounding, so choose the model for its features first and then the version. `plan` lists the features, says what the rounding does to answers and what the version names mean.

| Feature | Where it is read |
|---|---|
| Tools, thinking | The prompt template inside the model file |
| Context length | The model file |
| Pictures | Whether the repository has a picture reader (`mmproj`). `maxxer` cannot use it yet |
| Reduced refusals, origin, license | The name and tags on its page, so only as reliable as the uploader |

`maxxer search qwen4 --needs tools,thinking` leaves out models known not to have them. None of this measures how good the answers are.

## The server

Ask for a model by its name from `/v1/models`, or `default` for the loaded one. It is loaded on the first request. One local model is loaded at a time, and a switch waits for running answers.

- **Online models:** add a `[[provider]]` and ask for `name/model`. Keys are read from environment variables, never from the settings file.
- **Online fallback:** `online_fallback` uses a hosted model when a local one cannot start. That sends the conversation to that company, so it is off unless you set it. The `x-maxxer-served-by` response header says who answered.
- **Other devices:** `maxxer serve --lan`. Traffic is not encrypted, so only do this on a network you trust.

`/v1/chat/completions` works with both engines. `/v1/completions`, `/v1/responses` and `/v1/messages` work with llama.cpp and with providers that have them. Pictures are not supported yet.

## Staying on your computer

A GGUF model is numbers and text, so it cannot call home by itself. What can are the programs and services around it: a company's app or website, code shipped beside a model, or the engine. `maxxer` deals with each:

- **Only GGUF files are downloaded.** Code in a model's repository is never fetched or run.
- **Engines get no secrets.** Tokens, keys and passwords are removed from what they can see, and llama.cpp is started with `--offline`.
- **The firewall can enforce it.** On Windows, run `maxxer block` once from an administrator terminal, and again after moving an engine. The rule covers that engine file, also when another app starts it. It does not cover other programs. `maxxer doctor` shows whether it is on.
- **Hosted models are different.** A provider you add gets whatever you send it, wherever the company is. None is set up unless you do it.

A model can still write a link or a command in its answer. Another program that opens links or runs commands by itself could then leak something, so check what your chat app or agent is allowed to do.

## Fast or exact

For each word, LocalMaxxer's engine keeps the model's top 5 experts and, for the rest, prefers experts already in graphics memory. That is faster, but it is not quite the model as it was made. Set `exact = true` to turn it off and compare. This setting does not affect llama.cpp.

## How a model is placed

- The parts used for every word, and the conversation, go on the graphics card first.
- Experts fill what is left of the card. The rest stay in RAM.
- Per-layer embedding tables stay on the drive and are not counted.

These plans decide what to download. The engine makes the final placement when it loads.

## Limits

- Whether a model fits is an estimate. Conversation memory is counted at 16 bits per value, which is more than some engines use.
- Only the graphics card with the most memory is counted.
- The list of architectures llama.cpp supports is from 27 December 2026. An older build may support fewer.
- `lmx-engine` can only open a model that is alone in its folder. `pull` makes such folders.

## Tests

`cargo test` needs no graphics card, model or internet connection.
