from digant.physics.factory import PropagatorFactory
from digant.physics.numerical import NumericalPropagator
from digant.physics.sgp4_propagator import SGP4Propagator


def test_factory_build_all_layers(sample_tle):
    prop = PropagatorFactory.build(sample_tle, use_analytical=False)
    assert isinstance(prop, NumericalPropagator)


def test_factory_build_sgp4_only(sample_tle):
    prop = PropagatorFactory.build(sample_tle, use_analytical=True)
    assert isinstance(prop, SGP4Propagator)
