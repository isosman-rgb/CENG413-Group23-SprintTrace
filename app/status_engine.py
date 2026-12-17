from typing import Iterable


def derive_test_status(step_statuses: Iterable[str]) -> str:
    """
    Core status rules for a Test Run / Test Case:
    - Any step FAILED -> FAILED
    - All steps PASSED (and non-empty) -> PASSED
    - Some steps PASSED, others PENDING -> IN_PROGRESS
    - Otherwise -> NOT_RUN
    """
    statuses = [s.upper() for s in step_statuses]
    if not statuses:
        return "NOT_RUN"
    if any(s == "FAILED" for s in statuses):
        return "FAILED"
    if all(s == "PASSED" for s in statuses):
        return "PASSED"
    if any(s == "PASSED" for s in statuses):
        return "IN_PROGRESS"
    return "NOT_RUN"


def derive_requirement_status(test_statuses: Iterable[str]) -> str:
    """
    Core status rules for a Requirement:
    - Any linked test FAILED -> FAILED
    - All linked tests PASSED (and at least one test exists) -> VERIFIED
    - Otherwise (no tests or some not passed yet) -> WAITING_FOR_TESTS
    """
    statuses = [s.upper() for s in test_statuses]
    if not statuses:
        return "WAITING_FOR_TESTS"
    if any(s == "FAILED" for s in statuses):
        return "FAILED"
    if all(s == "PASSED" for s in statuses):
        return "VERIFIED"
    return "WAITING_FOR_TESTS"
