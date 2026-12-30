"""The producer and event identity Hermes saves for an app message."""

import json


OWNER = "bwapp-owner"


def phone_event_source(payload, profile, talk, key):
    """The saved source of this phone event, or None if it does not match."""
    try:
        envelope = payload["native_text_v1"]
        source, event = envelope["source"], envelope["event"]
        if ("automation" not in envelope and source["platform"] == "bwapp"
                and source["chat_type"] == "dm" and source.get("thread_id") is None
                and source["chat_id"] == talk and source["message_id"] == key and source["user_id"] == OWNER
                and source.get("profile") in (None, profile) and event["message_id"] == key
                and event["user_id"] == OWNER and event["allow_gateway_control"] is False):
            return source
    except (KeyError, TypeError, AttributeError):
        pass
    return None


def is_phone_admission(principal, wire, profile, talk, key):
    try:
        payload = json.loads(wire)
    except (ValueError, TypeError):
        return False
    source = phone_event_source(payload, profile, talk, key)
    if source is None:
        return False
    # Match SessionAuthority._admit_native's producer key, independently of the request id.
    expected = json.dumps([source.get("profile"), "bwapp", talk, None, OWNER], separators=(",", ":"))
    return principal == "messaging:" + expected
