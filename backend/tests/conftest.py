import pytest

from quant.config import load_config
from quant.mock import make_breakout_stock, make_index


@pytest.fixture(scope="session")
def cfg():
    return load_config()


@pytest.fixture
def breakout():
    return make_breakout_stock()


@pytest.fixture
def index_df():
    return make_index()
