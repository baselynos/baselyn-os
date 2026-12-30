"""Hermes platform registration for the Baselyn app."""


import logging

from .compat import INCOMPATIBLE, IncompatibleHermes, require_core, supports_guide, supports_steps


def register(ctx):
    try:
        require_core()
        from .adapter import BwAppAdapter, configured, env_enablement
        from . import background
        from .turn import (begin_tool_step, observe_interim, observe_stream_delta, observe_stream_end,
                           record_tool_step, report_seen, settle_guides_at_run_end, watch_tool)
    except (AttributeError, ImportError, IncompatibleHermes):
        logging.getLogger(__name__).warning(INCOMPATIBLE)
        return

    ctx.register_platform(
        name="bwapp",
        label="Baselyn app",
        adapter_factory=BwAppAdapter,
        check_fn=configured,
        validate_config=lambda config: configured(),
        env_enablement_fn=env_enablement,
        required_env=["BWAPP_LINE_URL", "BWAPP_LINE_KEY", "BWAPP_ALLOWED_USERS"],
        allowed_users_env="BWAPP_ALLOWED_USERS",
        allowlist_suppresses_pairing=True,
        allow_update_command=False,
        max_message_length=0,
        display_tier="high",
        display_overrides={
            "tool_progress": "off",
            "interim_assistant_messages": False,
            "show_reasoning": False,
            "long_running_notifications": False,
        },
        platform_hint="You are talking through the Baselyn app. It supports Markdown and local file attachments.",
    )
    ctx.register_middleware("tool_execution", watch_tool)
    if background.supported():
        background.install_spawn_binding()
    ctx.register_hook("post_tool_call", record_tool_step)
    ctx.register_hook("pre_llm_call", report_seen)
    if supports_guide():
        ctx.register_hook("post_llm_call", settle_guides_at_run_end)
    if supports_steps():
        ctx.register_hook("pre_tool_call", begin_tool_step)
        ctx.register_hook("on_stream_delta", observe_stream_delta)
        ctx.register_hook("on_stream_end", observe_stream_end)
        ctx.register_hook("on_interim_message", observe_interim)
