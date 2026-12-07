import json
import os
import sys
import zipfile


def main():
    request = json.load(sys.stdin)
    contents = []
    descriptor = os.open(request["output"], os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w+b") as output:
        with zipfile.ZipFile(
            output, "w", compression=zipfile.ZIP_DEFLATED,
            compresslevel=6, allowZip64=True,
        ) as archive:
            for entry in request["files"]:
                archive.write(entry["path"], entry["name"])
                contents.append(entry["name"])

            for entry in request["directories"]:
                source = entry["path"]
                prefix = entry["name"].replace(os.sep, "/").rstrip("/")
                for current, directories, files in os.walk(source, followlinks=False):
                    directories.sort()
                    files.sort()
                    relative = os.path.relpath(current, source)
                    base = prefix if relative == "." else prefix + "/" + relative.replace(os.sep, "/")
                    if relative == ".":
                        archive.writestr(base + "/", b"")
                        contents.append(base + "/")
                    for directory in directories:
                        name = base + "/" + directory + "/"
                        archive.writestr(name, b"")
                        contents.append(name)
                    for filename in files:
                        path = os.path.join(current, filename)
                        name = base + "/" + filename
                        archive.write(path, name)
                        contents.append(name)

            manifest = dict(request["manifest"], contents=contents)
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
