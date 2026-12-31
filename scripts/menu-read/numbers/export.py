"""digits.pt to numbers.onnx."""

import torch, train, sys

n = train.Net()
n.load_state_dict(torch.load("digits.pt"))
n.eval()


class E(torch.nn.Module):
    def __init__(s):
        super().__init__()
        s.n = n

    def forward(s, x):
        return s.n(x).exp()


torch.onnx.export(E(), (torch.zeros(1, 1, 32, 192),), "numbers.onnx", input_names=["x"], output_names=["p"], opset_version=17, dynamo=False)
