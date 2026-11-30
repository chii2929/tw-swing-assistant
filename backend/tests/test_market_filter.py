import pandas as pd

from quant.market_filter import market_state


def _idx(closes):
    return pd.DataFrame({"close": closes})


def test_bear_when_below_falling_ma60(cfg):
    closes = [100.0] * 60 + [100 - 0.5 * i for i in range(1, 30)]
    s = market_state(_idx(closes), cfg)
    assert s.bear and not s.allow_new_entries


def test_not_bear_when_below_ma_but_ma_rising(cfg):
    # long rally then sharp 1-day drop below MA60 while MA60 is still higher than yesterday
    closes = [50.0 + i for i in range(100)] + [110.0]
    s = market_state(_idx(closes), cfg)
    assert s.close < s.ma60
    assert not s.ma60_falling
    assert not s.bear


def test_not_bear_when_above_ma(cfg, index_df):
    assert market_state(index_df, cfg).allow_new_entries
