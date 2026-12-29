"""Picks simulators for Codemagic's launch check (codemagic.yaml).

Reads the JSON of `xcrun simctl list runtimes|devices available|devicetypes -j`
(three file paths) and prints candidates, best first, one per line:

    use  <udid>        <runtime-id> <name>   a simulator that already exists
    make <devicetype>  <runtime-id> <name>   one to create with simctl create

Newest iOS runtime first; on each runtime an iPad before an iPhone. Prints
nothing when the Mac has no iOS simulator at all. What it found goes to
stderr, so the Codemagic log shows why a check ran where it did.
"""
import json
import sys


def load(path, key, empty):
    try:
        with open(path) as f:
            return json.load(f).get(key) or empty
    except Exception as error:
        print(f"pick-simulator: can't read {path}: {error}", file=sys.stderr)
        return empty


def version(text):
    return [int(p) if p.isdigit() else 0 for p in str(text).split(".")]


def family(device_type):
    known = device_type.get("productFamily")
    if known:
        return known
    name = device_type.get("name", "")
    return "iPad" if "iPad" in name else "iPhone" if "iPhone" in name else ""


def main():
    runtimes_path, devices_path, types_path = sys.argv[1:4]
    runtimes = [
        r
        for r in load(runtimes_path, "runtimes", [])
        if r.get("isAvailable", True)
        and (r.get("platform") == "iOS" or "SimRuntime.iOS-" in r.get("identifier", ""))
    ]
    runtimes.sort(key=lambda r: version(r.get("version", "0")), reverse=True)
    devices = load(devices_path, "devices", {})
    all_types = load(types_path, "devicetypes", [])

    print(
        "pick-simulator: iOS runtimes "
        + (", ".join(f"{r.get('version')} ({len(devices.get(r['identifier'], []))} ready)" for r in runtimes) or "none"),
        file=sys.stderr,
    )

    for runtime in runtimes:
        rid = runtime["identifier"]
        for wanted in ("iPad", "iPhone"):
            for device in devices.get(rid, []):
                if device.get("isAvailable", True) and device.get("name", "").startswith(wanted):
                    print("use", device["udid"], rid, device["name"])
            supported = [t for t in runtime.get("supportedDeviceTypes") or [] if family(t) == wanted]
            if not supported:
                supported = [t for t in all_types if family(t) == wanted]
            # Newer models are listed last.
            for device_type in list(reversed(supported))[:3]:
                print("make", device_type["identifier"], rid, device_type.get("name", "?"))


if __name__ == "__main__":
    main()
