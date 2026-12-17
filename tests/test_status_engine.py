from app.status_engine import derive_requirement_status, derive_test_status


def test_any_failed_step_fails_test():
    assert derive_test_status(["PASSED", "FAILED", "PENDING"]) == "FAILED"


def test_all_passed_steps_pass_test():
    assert derive_test_status(["PASSED", "PASSED"]) == "PASSED"


def test_partial_passed_steps_in_progress():
    assert derive_test_status(["PASSED", "PENDING"]) == "IN_PROGRESS"


def test_empty_or_pending_steps_not_run():
    assert derive_test_status([]) == "NOT_RUN"
    assert derive_test_status(["PENDING", "PENDING"]) == "NOT_RUN"


def test_all_passed_tests_verify_requirement():
    assert derive_requirement_status(["PASSED", "PASSED"]) == "VERIFIED"


def test_any_failed_test_fails_requirement():
    assert derive_requirement_status(["PASSED", "FAILED", "NOT_RUN"]) == "FAILED"


def test_unrun_or_missing_tests_keep_requirement_waiting():
    assert derive_requirement_status(["PASSED", "NOT_RUN"]) == "WAITING_FOR_TESTS"
    assert derive_requirement_status([]) == "WAITING_FOR_TESTS"
