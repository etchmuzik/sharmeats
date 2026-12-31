"""Trains the numbers model. train.py EPOCHS [START.pt]"""

import torch, torch.nn as nn, numpy as np, time, multiprocessing as mp, gen, sys

torch.manual_seed(1)


def cb(i, o, s=(1, 1), k=3, g=1):
    return nn.Sequential(nn.Conv2d(i, o, k, s, k // 2, groups=g, bias=False), nn.BatchNorm2d(o), nn.Hardswish())


class Net(nn.Module):
    def __init__(s):
        super().__init__()
        s.a = nn.Sequential(
            cb(1, 24, (2, 1)),
            cb(24, 32, (1, 2)),
            cb(32, 48, (2, 1)),
            cb(48, 64),
            cb(64, 96, (2, 1)),
            cb(96, 96),
            nn.Conv2d(96, 128, (4, 1), bias=False),
            nn.BatchNorm2d(128),
            nn.Hardswish(),
        )
        s.b = nn.Sequential(
            nn.Conv1d(128, 128, 5, 1, 2, groups=128),
            nn.Conv1d(128, 128, 1),
            nn.BatchNorm1d(128),
            nn.Hardswish(),
            nn.Conv1d(128, 128, 5, 1, 2, groups=128),
            nn.Conv1d(128, 128, 1),
            nn.BatchNorm1d(128),
            nn.Hardswish(),
            nn.Dropout(0.1),
            nn.Conv1d(128, 23, 1),
        )

    def forward(s, x):
        return s.b(s.a(x).squeeze(2)).permute(0, 2, 1).log_softmax(2)


def dec(lp):
    out = []
    for r in lp.argmax(2).cpu().numpy():
        l = []
        p = 0
        for c in r:
            if c and c != p:
                l.append(int(c))
            p = c
        out.append(l)
    return out


if __name__ == "__main__":
    ctx = mp.get_context("spawn")
    pool = ctx.Pool(1)
    EP = int(sys.argv[1])
    N = 60000
    job = lambda e: pool.map_async(gen.many, [(50000 + e * 100 + k, N // 8) for k in range(8)])
    net = Net()
    (net.load_state_dict(torch.load(sys.argv[2])) if len(sys.argv) > 2 else None)
    print(sum(p.numel() for p in net.parameters()))
    vX, vL = gen.many((999999, 4000))
    vX = torch.from_numpy(vX).float().div(80)[:, None]
    nxt = job(1)
    steps = EP * N // 128
    opt = torch.optim.AdamW(net.parameters(), lr=2.5e-3, weight_decay=1e-2)
    sch = torch.optim.lr_scheduler.OneCycleLR(opt, 2.5e-3, total_steps=steps + 5, pct_start=0.1)
    torch.set_num_threads(3)
    for e in range(EP):
        r = nxt.get()
        nxt = job(e + 2) if e + 1 < EP else None
        X = np.concatenate([a for a, _ in r])
        L = sum([l for _, l in r], [])
        wd = np.array([(np.abs(X[i]).max(0) > 0).nonzero()[0].max(initial=8) + 1 for i in range(len(L))])
        P = np.argsort(wd + np.random.uniform(-12, 12, len(wd)))
        B = [P[i : i + 128] for i in range(0, len(P) - 127, 128)]
        np.random.shuffle(B)
        net.train()
        t = time.time()
        tot = 0
        for ix in B:
            w = min(192, int(np.ceil((wd[ix].max() + np.random.randint(0, 17)) / 8) * 8))
            x = torch.from_numpy(X[ix][:, :, :w]).float().div(80)[:, None]
            y = [torch.tensor(L[j]) for j in ix]
            lp = net(x).permute(1, 0, 2)
            loss = nn.functional.ctc_loss(
                lp, torch.cat(y), torch.full((len(ix),), lp.shape[0]), torch.tensor([len(q) for q in y]), zero_infinity=True
            )
            opt.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 2)
            opt.step()
            sch.step()
            tot += loss.item()
        net.eval()
        with torch.no_grad():
            d = dec(torch.cat([net(vX[i : i + 500]) for i in range(0, 4000, 500)]))
        ok = np.mean([a == b for a, b in zip(d, vL)])
        print(e, round(tot / (len(P) // 128), 4), "val", round(ok, 4), round(time.time() - t), "s", flush=True)
        torch.save(net.state_dict(), "digits.pt")
