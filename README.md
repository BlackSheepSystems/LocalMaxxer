# LocalMaxxer, BlackSheep fork

This is a fork of [LocalMaxxer](https://github.com/LocalMaxxer/LocalMaxxer) 0.2.0 with two additions by BlackSheep:

1. **Use models already on your PC.** The app finds compatible GGUF files in your model folder instead of only the ones it downloaded itself.
2. **A local server.** Other programs, and other devices on your network if you allow them, can use the model through an OpenAI-compatible address. Coding agents can use their own tools with it.

There is also **[maxxer](maxxer/README.md)**, a separate Rust program that finds, downloads and serves mixture-of-experts models from Hugging Face. It works without the app.

## Who made what

**LocalMaxxer is the work of the [LocalMaxxer project](https://github.com/LocalMaxxer/LocalMaxxer).** The app, its inference engine and everything not listed here are theirs. Their documentation is kept in [README-ORIGINAL.md](README-ORIGINAL.md).

BlackSheep's part is the two additions above. You can see [every changed line here](https://github.com/LocalMaxxer/LocalMaxxer/compare/main...BlackSheepSystems:LocalMaxxer:blacksheep). This fork is unofficial: the original project did not make or endorse these additions, so please do not report problems with them there.

## Contents

- [Part 1: Models already on your PC](#part-1-models-already-on-your-pc)
- [Part 2: The local server](#part-2-the-local-server)
- [Install and undo](#install-and-undo)
- [Troubleshooting](#troubleshooting)
- [What changed in the code](#what-changed-in-the-code)

# Part 1: Models already on your PC

## The problem

LocalMaxxer 0.2.0 only lists models from its own download list. A compatible file you already have does not appear, even if it is inside the model folder you picked in Settings.

There is a second problem behind the first. The engine does not report the name of a version outside its built-in list, so the app would reload the whole model before every message.

## What this fork does

- Searches your model folder, up to four levels of subfolders deep, for complete GGUF files the engine can run.
- Lists them under **Already on this PC** on the setup screen and in **Settings > Models**, and offers them in the model picker.
- Adds a **Choose folder** button to the setup screen, so you can pick your own model folder from the start.
- Loads a model once and keeps it loaded between messages.
- Marks models that LocalMaxxer has already downloaded as "downloaded" on the setup screen.

## Which models work

| Model | Works? |
|---|---|
| Qwen4 35B-A3B GGUF, including fine-tunes with the same structure | Yes |
| LFM2.5 8B-A1B GGUF | Should work, not tested |
| Split GGUF files | Yes, if every part is in the same folder (tested with small sample files only) |
| Dense models, such as Llama, Gemma 3 or Qwen3 4B | No, the engine cannot run them |
| Other mixture-of-experts models | Not listed by this fork |
| Files with missing parts or missing tensors | Skipped |

Two Qwen4 35B-A3B fine-tunes (IQ4_XS and Q6_K_P) were tested on Windows 11 with a 16 GB NVIDIA laptop GPU and 64 GB of RAM. Linux and macOS have not been tested.

# Part 2: The local server

Turn it on in **Settings > Local server**. It is off by default and runs while LocalMaxxer is open.

| Setting | What to enter in the other program |
|---|---|
| Base URL | `http://127.0.0.1:8484/v1` on the same PC, or the address shown for other devices |
| API key | The access key shown in Settings |
| Model | `default` for the loaded model, or a name from `/v1/models` |

Quick test in PowerShell:

```powershell
$body = @{ model = "default"; messages = @(@{ role = "user"; content = "Say hello." }) } | ConvertTo-Json -Depth 5
Invoke-RestMethod http://127.0.0.1:8484/v1/chat/completions -Method Post -ContentType application/json -Headers @{ Authorization = "Bearer YOUR-KEY" } -Body $body
```

**Other devices:** turn on **Other devices on my network**. Windows Firewall may ask you to allow LocalMaxxer. If Windows treats your network as public, allow it for public networks too, or change the network to private if you trust it.

**Coding agents:** set **Context for connected programs** to 64K or more, if your PC has the memory for it.

**What it supports**

- `GET /v1/models` and `POST /v1/chat/completions`, with or without streaming
- `tools` and tool results, `tool_choice`, `stop`, `max_tokens`, `temperature`, `top_p`, `top_k`
- Thinking through `reasoning_effort` (`none`, `low`, `medium`, `high`, `xhigh`). It is off unless asked for, and is returned as `reasoning_content`

**What it does not support**

- Images, audio and files, `n` above 1, `logprobs`, embeddings, and the Responses and Anthropic message formats. Programs that only speak those need a translating proxy
- Guaranteed JSON or forced tool calls. `response_format` and `tool_choice: "required"` are passed on as instructions, so check the result

**One request at a time.** Others wait in line, up to 16 at once including the one being answered. Asking for a different model makes LocalMaxxer switch, which takes a while. A switch waits for a chat you have running in the app. If you switch models in the app, a running request is cut off with an error.

**Security**

- Every request needs the key. Connections from internet addresses are refused.
- Connected programs can only use the model. They cannot reach LocalMaxxer's own file, command, browser or PC control tools, or your chats. Their tools run in the other program, not in LocalMaxxer.
- Traffic is not encrypted, so only allow other devices on a network you trust. Do not forward the port to the internet.
- The server keeps running while the app is locked with a PIN.

# Install and undo

## Install

There is no installer for this fork. Its additions are built from source and copied into a normal LocalMaxxer 0.2.0 install. The installers and one-line install commands in the original README give you LocalMaxxer without them.

You need Git, Node.js, [Rust](https://rustup.rs), and the C++ build tools from Visual Studio. You also need `glslang.exe`, from the Windows zip on the [glslang 16.6.0 release page](https://github.com/KhronosGroup/glslang/releases/tag/16.6.0). After installing them, open a new PowerShell window so that the commands are found. The steps below are for PowerShell on Windows, with LocalMaxxer 0.2.0 installed in its default folder.

**1. Install LocalMaxxer 0.2.0** from the original project's [0.2.0 release page](https://github.com/LocalMaxxer/LocalMaxxer/releases/tag/v0.2.0). Their other download links give you the newest version, which may not match. Before you continue, check that **Settings > About & updates** shows 0.2.0.

**2. Get this fork.** `blacksheep` is the branch with the additions.

```powershell
git clone -b blacksheep https://github.com/BlackSheepSystems/LocalMaxxer
cd LocalMaxxer
```

**3. Build the app.**

```powershell
cd app
npm ci
npm run build
```

If PowerShell blocks `npm`, use `npm.cmd` instead.

Then build the engine. Without this step the server still works for chat, but not for other programs' tools or for `temperature`, `top_p` and `top_k`.

```powershell
$env:LMX_GLSLANG = "C:\path\to\glslang.exe"
cd ..\engine
cargo build --release
cd ..\app
```

**4. Close LocalMaxxer, back up the installed app, then copy the new files in.** Run this from the same `app` folder.

```powershell
$installed = "$env:LOCALAPPDATA\Programs\LocalMaxxer\resources"
if (-not (Test-Path "$installed\app-original")) { Copy-Item "$installed\app" "$installed\app-original" -Recurse }
Copy-Item dist\main\*.js "$installed\app\dist\main\" -Force
Copy-Item ui\js\*.js "$installed\app\ui\js\" -Force
Copy-Item ui\styles.css "$installed\app\ui\" -Force
if (-not (Test-Path "$installed\engine-original")) { Copy-Item "$installed\engine" "$installed\engine-original" -Recurse }
Copy-Item ..\engine\target\release\lmx-engine.exe "$installed\engine\" -Force
```

If you skipped the engine build, leave out the last two lines.

The two lines that start with `if` make the backups, and skip them if you already have some. If you have updated LocalMaxxer since you last did this, delete the old `app-original` and `engine-original` folders first, so that the backups match your current version. If a copy fails because a file is in use, LocalMaxxer is still closing: wait a moment and run it again.

**5. Open LocalMaxxer and choose your model folder.** You can use any folder. Until you choose one, LocalMaxxer uses its own default folder.

- **First time opening the app:** click **Choose folder** on the "Choose a model" screen.
- **Any time later:** go to **Settings > Storage > Model files folder** and click **Change**.

Pick the folder that holds your models, or one above it. After adding new files to it, restart the app. New downloads also go into this folder.

## Undo it

Close LocalMaxxer, then run:

```powershell
$installed = "$env:LOCALAPPDATA\Programs\LocalMaxxer\resources"
if (Test-Path "$installed\app-original") {
  Remove-Item "$installed\app" -Recurse
  Rename-Item "$installed\app-original" app
} else {
  "No app backup found, so the app was not changed."
}
if (Test-Path "$installed\engine-original") {
  Remove-Item "$installed\engine" -Recurse
  Rename-Item "$installed\engine-original" engine
} else {
  "No engine backup found, so the engine was not changed."
}
```

You can then delete any folders starting with `local-` inside your model folder's `qwen4-35b-a3b` and `lfm2.5-8b-a1b` folders. First make sure the original model files still exist somewhere else, because a link can be the last copy.

## Good to know about linked models

**Your files are linked, not copied.** The engine only looks in certain folders, so this fork creates a hard link to each model in a folder starting with `local-`. This uses no extra disk space, but:

- The drive must support hard links. NTFS does; exFAT does not.
- Deleting the original file does not free the space while the link exists. LocalMaxxer then shows the model as "the only copy on this PC" and offers a delete button.
- LocalMaxxer will not delete a linked model while its original still exists, except through the erase features below.

**The PIN and panic erase features can delete your models.** Three wrong PINs, or the panic button, erase:

- all chats, jobs and settings;
- the `qwen4-35b-a3b` and other model folders inside your chosen model folder, including files put there by other apps;
- the **entire** default model folder (`%LOCALAPPDATA%\LocalMaxxer\models`) if you never chose a folder of your own.

This is how LocalMaxxer already worked, and this fork does not change it. Keep a copy of important models somewhere else, and avoid setting a PIN if another app shares the folder.

**Updates remove these additions.** Installing a LocalMaxxer update replaces the changed files. This fork is based on 0.2.0 and may need changes to fit newer versions.

## Troubleshooting

**A model is not listed.** Check that it is one of the supported models, that every part is present, and that it is inside the model folder. Then restart the app. These are skipped on purpose: shortcuts and symbolic links, 1-bit (IQ1) files, and helper files with `mtp`, `draft`, `dflash`, `eagle`, `mmproj` or `imatrix` as a separate word in the name.

**The model says it cannot see your files.** This is separate from these additions. Turn on **Tools** with the wrench button under the message box, choose a folder, and include the full path in your message. LocalMaxxer only gives the model its tools when a message appears to need them.

**Another device cannot connect.** Check that **Other devices on my network** is on, that LocalMaxxer is open, that Windows Firewall allows it, and that both devices are on the same network.

**A program says tools are not supported.** The engine was not replaced. Build it and copy it in, as in step 3 and step 4.

**A request says it is longer than the context length.** Raise **Context for connected programs**, then send it again.

## What changed in the code

| File | Change |
|---|---|
| `app/src/main/local.ts` (new) | Finds, checks and links model files |
| `app/src/main/modelGate.ts` (new) | Tracks the loaded version and prevents repeat reloads |
| `app/src/main/apiServer.ts` (new) | The local server |
| `app/src/main/main.ts`, `downloads.ts`, `preload.ts` | Connect the new parts to the app |
| `app/src/renderer/onboarding.ts`, `chat.ts`, `downloads.ts`, `api.ts`, `app/ui/styles.css` | Setup screen and Settings |
| `engine/src/main.rs`, `runtime.rs` | Tools sent by other programs, and sampling settings |
| `engine/src/json.rs`, `ipc.rs`, `tokenizer.rs` | A malformed message no longer stops the engine, and very long unbroken text is read faster |

## License

LocalMaxxer is released under the [MIT License](LICENSE), copyright LocalMaxxer. BlackSheep's additions are offered under the same license.
