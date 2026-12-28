# MIT License - Copyright (c) 2026 hrishi (see backend/LICENSE)
"""
DIGANT API - TraCSS Autonomous Negotiation
========================================
"""

import logging
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from digant.api.middleware import require_api_key

logger = logging.getLogger("digant.api.negotiate")
router = APIRouter(prefix="/negotiate", tags=["Negotiation"])


class TraCSSNegotiationRequest(BaseModel):
    our_sat_id: str = Field(..., description="NORAD ID of our satellite.")
    their_sat_id: str = Field(..., description="NORAD ID of external satellite.")
    tca: datetime = Field(..., description="Time of Closest Approach.")
    pc: float = Field(..., description="Probability of Collision.")
    their_fuel_mass_kg: float = Field(..., ge=0.0, description="External propellant mass (kg).")
    their_maneuver_capability: bool = Field(..., description="Can external satellite maneuver?")


class TraCSSNegotiationResponse(BaseModel):
    decision: str
    reason: str


@router.post(
    "/",
    response_model=TraCSSNegotiationResponse,
    dependencies=[Depends(require_api_key)],
)
def negotiate_maneuver(request: TraCSSNegotiationRequest) -> TraCSSNegotiationResponse:
    logger.info(
        f"Negotiation request: {request.our_sat_id} vs {request.their_sat_id} "
        f"at TCA {request.tca} with Pc={request.pc:.2e}"
    )

    if request.pc < 1e-6:
        raise HTTPException(
            status_code=400, detail="Pc is too low to trigger automated negotiation."
        )

    if not request.their_maneuver_capability:
        return TraCSSNegotiationResponse(
            decision="WE_WILL_MANEUVER",
            reason="External satellite lacks maneuver capability. DIGANT operator assumes burden.",
        )

    OUR_FUEL_MASS_KG = 50.0
    if request.their_fuel_mass_kg < 5.0 and OUR_FUEL_MASS_KG >= 5.0:
        return TraCSSNegotiationResponse(
            decision="WE_WILL_MANEUVER",
            reason="External satellite is in critical fuel state (< 5kg). DIGANT operator assumes burden.",
        )

    if OUR_FUEL_MASS_KG >= request.their_fuel_mass_kg:
        return TraCSSNegotiationResponse(
            decision="WE_WILL_MANEUVER",
            reason="DIGANT operator has higher fuel reserves. We will execute avoidance.",
        )

    return TraCSSNegotiationResponse(
        decision="YOU_MUST_MANEUVER",
        reason="External satellite possesses equal or greater fuel reserves. Please execute avoidance.",
    )
