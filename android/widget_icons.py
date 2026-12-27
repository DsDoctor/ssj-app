"""Compile the app's local Tabler outline icons for RemoteViews. No network or SDK plugins."""
from pathlib import Path
import sys
from xml.etree import ElementTree as ET

source, target = map(Path, sys.argv[1:])
target.mkdir(parents=True)
for icon in sorted(source.glob("*.svg")):
    svg = ET.parse(icon).getroot()
    if svg.get("stroke") != "currentColor":
        continue
    assert svg.get("viewBox") == "0 0 24 24", icon
    vector = ET.Element("vector", {
        "xmlns:android": "http://schemas.android.com/apk/res/android",
        "android:width": "24dp", "android:height": "24dp",
        "android:viewportWidth": "24", "android:viewportHeight": "24",
    })
    for element in svg:
        if element.get("stroke") == "none":
            continue
        if element.tag.endswith("}circle"):
            # receipt-tax uses two small filled dots.
            x, y, r = (float(element.get(k)) for k in ("cx", "cy", "r"))
            data = f"M{x-r},{y}a{r},{r} 0 1 0 {2*r},0a{r},{r} 0 1 0 {-2*r},0"
        else:
            data = element.attrib["d"]
        ET.SubElement(vector, "path", {
            "android:pathData": data, "android:strokeWidth": "2" if icon.stem == "plus" else "1.55",
            "android:strokeLineCap": "round", "android:strokeLineJoin": "round",
            "android:strokeColor": "@color/teal",
        })
    name = "glyph_" + icon.stem.replace("-", "_") + ".xml"
    ET.ElementTree(vector).write(target / name, encoding="utf-8")
