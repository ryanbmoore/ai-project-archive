AI Project Archive — Firefox Extension

Preserve your AI projects. Keep the conversations, files, structure and history.

AI platforms are increasingly becoming places where people build substantial projects, accumulate research, develop ideas and maintain long-running conversations. But moving or preserving that work outside the platform can be difficult.

AI Project Archive is a Firefox extension designed to export complete AI projects into structured, portable ZIP archives.

Current status

Working and tested: Firefox

The current implementation supports:

- Claude — project export tested and confirmed.
- ChatGPT — project export tested and confirmed.

Other AI platforms are potential future additions.

What it preserves

Depending on what the platform makes accessible, exports can include:

- Individual project structure and metadata.
- Conversations, with speaker attribution and message order.
- Readable Markdown versions of conversations.
- Original conversation JSON and underlying metadata.
- Project knowledge and conversation attachments.
- AI-generated files and other discovered assets.
- A human-readable export audit.
- A machine-readable JSON manifest.
- File sizes and SHA-256 checksums for downloaded files.

The intention is not simply to download conversations, but to preserve the context and relationships that make an AI project useful.

Transparent archiving

Not every file referenced by an AI platform is necessarily accessible through its web application.

Rather than silently ignoring missing material, the exporter records what it discovers and distinguishes between:

- Successfully downloaded and verified files.
- Text-only representations.
- Unavailable files and failed retrievals.
- References that are not actual conversation attachments.
- Items that could not be inspected or retrieved.

The archive therefore provides an auditable record of what was preserved and what was not.

Browser support

Firefox only at present.

The extension is currently developed and tested for Firefox. Support for Chrome, Edge and other browsers is not currently available.

Installation

Option 1: Try it in Firefox (temporary installation)

This installs the extension directly from the downloaded source files. It is intended for testing.

1.  On the GitHub repository page, select Code → Download ZIP.
2.  Extract the downloaded ZIP file to a folder on your computer.
3.  Open Firefox.
4.  Enter about:debugging#/runtime/this-firefox in the address bar.
5.  Select This Firefox if it is not already selected.
6.  Click Load Temporary Add-on…
7.  Browse to the extracted AI Project Archive folder and select manifest.json.
8.  Firefox will load the extension.

With the extension loaded, open ChatGPT or Claude and use the exporter.

Important: A temporary add-on is removed when Firefox restarts. To use it again, repeat the loading steps.

Option 2: Install a signed release permanently

A permanent release must be packaged and signed before installation. The source-code folder downloaded from GitHub is not itself a permanent Firefox installation.

When a signed .xpi release is available:

1.  Save the .xpi file to your computer.
2.  In Firefox, open Add-ons and themes.
3.  Open the settings menu (gear icon).
4.  Select Install Add-on From File…
5.  Choose the downloaded .xpi file and confirm.

Future development

The longer-term objective is to support additional AI platforms.

Potential future work includes:

- Other AI assistants and project-based platforms.
- Improved export presentation and user interface.
- Additional project metadata and asset preservation.
- Broader compatibility as platforms expose or change their data interfaces.

Future support will depend on technical feasibility and access to the underlying project data.

Important limitations

This project uses interfaces and data structures exposed by the AI platforms' web applications. These are not guaranteed to remain stable.

The exporter cannot guarantee preservation of information that a platform does not expose or permit it to retrieve. An export should therefore be understood as an archive of accessible project data, with limitations documented in its audit.

Project philosophy

AI conversations and projects can become valuable bodies of work. They should not be trapped indefinitely inside a single platform.

This project aims to make that work portable, inspectable and independently preservable.

------------------------------------------------------------------------

Current focus: Reliable Claude and ChatGPT project archiving in Firefox.
