"""
Sales statistics and analytics router for the Store Intelligence API.
Provides detailed financial, itemized, and categorized sales performance dashboards.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status, Query
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models import PosTransaction, PosLineItem

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/stores", tags=["statistics"])


@router.get(
    "/{store_id}/statistics/sales-summary",
    status_code=status.HTTP_200_OK,
    summary="Get aggregated sales KPI metrics",
)
async def get_sales_summary(
    store_id: str,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Get aggregated sales summary (revenue, txns, averages, totals) from POS data."""
    stmt = select(
        func.sum(PosTransaction.basket_value_inr).label("total_revenue"),
        func.count(PosTransaction.transaction_id).label("total_txns"),
        func.avg(PosTransaction.basket_value_inr).label("avg_basket"),
        func.max(PosTransaction.basket_value_inr).label("max_basket"),
        func.min(PosTransaction.basket_value_inr).label("min_basket"),
        func.sum(PosTransaction.item_count).label("total_items"),
    ).where(PosTransaction.store_id == store_id)

    result = await db.execute(stmt)
    row = result.fetchone()

    total_revenue = float(row.total_revenue) if row and row.total_revenue is not None else 0.0
    total_txns = int(row.total_txns) if row and row.total_txns is not None else 0
    avg_basket = float(row.avg_basket) if row and row.avg_basket is not None else 0.0
    max_basket = float(row.max_basket) if row and row.max_basket is not None else 0.0
    min_basket = float(row.min_basket) if row and row.min_basket is not None else 0.0
    total_items = int(row.total_items) if row and row.total_items is not None else 0

    return {
        "store_id": store_id,
        "total_revenue_inr": round(total_revenue, 2),
        "total_transactions": total_txns,
        "avg_basket_value_inr": round(avg_basket, 2),
        "max_basket_value_inr": round(max_basket, 2),
        "min_basket_value_inr": round(min_basket, 2),
        "total_items_sold": total_items,
    }


@router.get(
    "/{store_id}/statistics/sales-timeline",
    status_code=status.HTTP_200_OK,
    summary="Get time-bucketed sales metrics",
)
async def get_sales_timeline(
    store_id: str,
    granularity: str = Query("hour", enum=["hour", "day"]),
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Get time-bucketed sales count and revenue (day or hour) for timeline charting."""
    stmt = select(PosTransaction).where(PosTransaction.store_id == store_id).order_by(PosTransaction.timestamp.asc())
    result = await db.execute(stmt)
    txns = result.scalars().all()

    timeline_dict = {}
    for txn in txns:
        ts = txn.timestamp
        if granularity == "hour":
            key = ts.replace(minute=0, second=0, microsecond=0).isoformat()
        else:  # day
            key = ts.replace(hour=0, minute=0, second=0, microsecond=0).isoformat()

        if key not in timeline_dict:
            timeline_dict[key] = {"transaction_count": 0, "revenue_inr": 0.0}
        timeline_dict[key]["transaction_count"] += 1
        timeline_dict[key]["revenue_inr"] += txn.basket_value_inr

    timeline_list = [
        {
            "timestamp": k,
            "transaction_count": v["transaction_count"],
            "revenue_inr": round(v["revenue_inr"], 2),
        }
        for k, v in timeline_dict.items()
    ]

    return {
        "store_id": store_id,
        "granularity": granularity,
        "timeline": timeline_list,
    }


@router.get(
    "/{store_id}/statistics/product-breakdown",
    status_code=status.HTTP_200_OK,
    summary="Get category-level and SKU-level sales breakdowns",
)
async def get_product_breakdown(
    store_id: str,
    db: AsyncSession = Depends(get_db),
) -> Any:
    """Get itemized and categorized sales performance stats from POS line items."""
    stmt = select(PosLineItem).where(PosLineItem.store_id == store_id)
    result = await db.execute(stmt)
    items = result.scalars().all()

    products_dict = {}
    categories_dict = {}

    for item in items:
        sku = item.sku_id
        cat = item.category or "Unknown"
        revenue = item.quantity * item.unit_price_inr

        # SKU-level grouping
        if sku not in products_dict:
            products_dict[sku] = {
                "sku_id": sku,
                "category": cat,
                "quantity_sold": 0,
                "total_revenue_inr": 0.0,
                "prices": [],
            }
        products_dict[sku]["quantity_sold"] += item.quantity
        products_dict[sku]["total_revenue_inr"] += revenue
        products_dict[sku]["prices"].append(item.unit_price_inr)

        # Category-level grouping
        if cat not in categories_dict:
            categories_dict[cat] = {
                "category": cat,
                "quantity_sold": 0,
                "total_revenue_inr": 0.0,
                "skus": set(),
            }
        categories_dict[cat]["quantity_sold"] += item.quantity
        categories_dict[cat]["total_revenue_inr"] += revenue
        categories_dict[cat]["skus"].add(sku)

    # Compile products list
    products_list = []
    for sku, data in products_dict.items():
        avg_price = sum(data["prices"]) / len(data["prices"]) if data["prices"] else 0.0
        products_list.append({
            "sku_id": sku,
            "category": data["category"],
            "quantity_sold": data["quantity_sold"],
            "total_revenue_inr": round(data["total_revenue_inr"], 2),
            "avg_unit_price_inr": round(avg_price, 2),
        })
    # Sort by revenue descending
    products_list.sort(key=lambda x: x["total_revenue_inr"], reverse=True)

    # Compile categories list
    categories_list = []
    for cat, data in categories_dict.items():
        categories_list.append({
            "category": cat,
            "quantity_sold": data["quantity_sold"],
            "total_revenue_inr": round(data["total_revenue_inr"], 2),
            "product_count": len(data["skus"]),
        })
    # Sort by revenue descending
    categories_list.sort(key=lambda x: x["total_revenue_inr"], reverse=True)

    return {
        "store_id": store_id,
        "products": products_list,
        "categories": categories_list,
    }
