"""Async database engine and session for the app role.

PgBouncer runs in transaction mode, so server-side prepared statements must not be
cached per connection: asyncpg's statement cache is off and each prepared statement
gets a unique name. NullPool leaves pooling to PgBouncer.

The engine is built once at startup (lifespan), so a bad DATABASE_URL fails at boot.
"""

from collections.abc import AsyncIterator
from uuid import uuid4

from fastapi import Request
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool


def create_engine(database_url: str) -> AsyncEngine:
    return create_async_engine(
        database_url,
        poolclass=NullPool,
        hide_parameters=True,  # error logs never carry row values (personal data)
        connect_args={
            "timeout": 5,  # connect timeout (seconds)
            "statement_cache_size": 0,
            "prepared_statement_cache_size": 0,
            "prepared_statement_name_func": lambda: f"__asyncpg_{uuid4()}__",
        },
    )


def get_sessionmaker(request: Request) -> async_sessionmaker[AsyncSession]:
    sessionmaker: async_sessionmaker[AsyncSession] = request.app.state.sessionmaker
    return sessionmaker


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with get_sessionmaker(request)() as session:
        yield session
