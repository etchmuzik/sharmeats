#!/usr/bin/env python3
"""Packs the menu-reading models for the dashboards: weights as 16-bit numbers, gzipped.

Half the download, and the runtime widens them again when it loads. Needs onnx and
numpy. Where the models come from, and their licences: docs/menu-reading.md.

  pack-models.py finder ch_PP-OCRv4_det_infer.onnx
  pack-models.py letters arabic_PP-OCRv5_rec_infer.onnx
  pack-models.py numbers numbers.onnx
"""
import gzip, hashlib, pathlib, sys
import numpy as np, onnx
from onnx import TensorProto, helper, numpy_helper

# The published files (RapidOCR model list, v3.10.0). The numbers model is ours.
SOURCE = {
    'finder': 'd2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9',
    'letters': 'c1192e632d0baa9146ae5b756a0e635e3dc63c1733737ebfd1629e87144e9295',
}
name, source = sys.argv[1], pathlib.Path(sys.argv[2]).read_bytes()
if name in SOURCE and hashlib.sha256(source).hexdigest() != SOURCE[name]:
    sys.exit(f'{sys.argv[2]} is not the published {name} model')
out = pathlib.Path(__file__).resolve().parents[2] / 'packages/menu-read/models'
model = onnx.load_from_string(source)
for entry in model.metadata_props:
    if entry.key == 'character':
        (out / 'dictionary.txt.gz').write_bytes(gzip.compress(entry.value.encode(), 9, mtime=0))
del model.metadata_props[:]
casts = []

def shrink(tensor):
    values = numpy_helper.to_array(tensor)
    half = values.astype(np.float16)
    if values.size < 64 or not np.isfinite(half).all():
        return None
    return numpy_helper.from_array(half, tensor.name + '_half')

for tensor in list(model.graph.initializer):
    if tensor.data_type == TensorProto.FLOAT and (small := shrink(tensor)):
        model.graph.initializer.remove(tensor)
        model.graph.initializer.append(small)
        casts.append(helper.make_node('Cast', [small.name], [tensor.name], to=TensorProto.FLOAT))
for node in model.graph.node:  # Paddle keeps weights in Constant nodes.
    if node.op_type == 'Constant':
        for attribute in node.attribute:
            if attribute.name == 'value' and attribute.t.data_type == TensorProto.FLOAT:
                tensor = attribute.t
                tensor.name = node.output[0]
                if small := shrink(tensor):
                    model.graph.initializer.append(small)
                    node.op_type = 'Cast'
                    node.input.append(small.name)
                    del node.attribute[:]
                    node.attribute.append(helper.make_attribute('to', TensorProto.FLOAT))
                    break
for cast in reversed(casts):
    model.graph.node.insert(0, cast)
onnx.checker.check_model(model)
packed = gzip.compress(model.SerializeToString(), 9, mtime=0)
(out / f'{name}.onnx.gz').write_bytes(packed)
print(name, len(source), '->', len(packed))
