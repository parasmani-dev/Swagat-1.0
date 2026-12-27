"""Call-local keypad authentication. Never forward digits to speech services."""

import json
import os
import threading
import re
from datetime import date, datetime
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from demo_booking import DemoBooking


class PatientKeypad:
    def __init__(self, port, caller):
        self.port = port
        self.call_id = None
        self.closed = False
        self.pending_digits = 0
        self.lock = threading.Lock()
        self.service = {"Content-Type": "application/json",
                        "Authorization": "Bearer " + os.environ.get("SWAGAT_SERVICE_TOKEN", "mock-service")}
        self.mobile = "+" + caller if caller != "unknown" else None
        self.patient_id = ""
        self.digits = ""
        self.first_pin = None
        self.enrolling = False
        self.booking = None
        self.registration = None

    @property
    def private_entry(self):
        return bool(self.pending_digits or self.digits or self.first_pin or (self.patient_id and not self.booking))

    def post(self, path, body):
        request = Request(f"http://127.0.0.1:{self.port}{path}", json.dumps(body).encode(), self.service)
        with urlopen(request, timeout=5) as response:
            return json.load(response)

    def close(self):
        with self.lock:
            self.closed = True
            self.clear_session()

    def clear_session(self):
        self.digits = ""
        self.first_pin = None
        self.patient_id = ""
        self.registration = None
        self.booking = None
        if self.call_id:
            self.post("/v1/voice/end", {"callId": self.call_id})
            self.call_id = None

    def register(self, transcript):
        """Collect registration details locally, outside the booking model."""
        command = transcript.strip(" .!?").lower()
        if command in ("stop", "cancel", "cancel registration"):
            self.registration = None
            return "Registration stopped. No patient was created."
        if self.registration is None:
            if not self.mobile or not re.fullmatch(r"\+[1-9][0-9]{7,14}", self.mobile):
                return "I cannot identify your number. Please contact reception to register."
            self.registration = {}
            return "I can register you using this phone number. What is your full name?"
        details = self.registration
        if "name" not in details:
            name = re.sub(r"^(?:my name is|i am|i'm|this is)\s+", "", transcript.strip(" .!?"), flags=re.I)
            if len(name) > 100 or not any(ch.isalpha() for ch in name) or not all(
                    ch.isalpha() or ch in " .'-’" for ch in name):
                return "Please say your name again."
            details["name"] = name
            return "What is your date of birth? Please say the day, month and four digit year."
        if "dateOfBirth" not in details:
            value = re.sub(r"^(?:i was born on|my date of birth is|my birthday is|on)\s+", "", command)
            value = re.sub(r"(?<=\d)(?:st|nd|rd|th)\b", "", value).replace(",", "")
            for fmt in ("%d %B %Y", "%d %b %Y", "%B %d %Y", "%b %d %Y", "%d/%m/%Y", "%d-%m-%Y", "%Y-%m-%d"):
                try:
                    born = datetime.strptime(value, fmt).date()
                    break
                except ValueError:
                    continue
            else:
                born = None
            if not born or born.year < 1900 or born > date.today():
                return "Please repeat your date of birth, for example, 15 March 1995."
            details["dateOfBirth"] = born.isoformat()
            return "What gender should I record? You can say male, female, other, or prefer not to say."
        if "gender" not in details:
            gender = re.sub(r"^(?:i am|i'm|my gender is)\s+", "", command)
            gender = {"man": "male", "woman": "female", "prefer not to say": "undisclosed",
                      "non-binary": "other", "nonbinary": "other"}.get(gender, gender)
            if gender not in ("male", "female", "other", "undisclosed"):
                return "Please say male, female, other, or prefer not to say."
            details["gender"] = gender
            born = date.fromisoformat(details["dateOfBirth"]).strftime("%d %B %Y")
            return (f"I have {details['name']}, born {born}, gender {gender}, using this phone number. "
                    "Should I register you? Say yes to confirm or no to start again.")
        if command in ("no", "no thanks", "no thank you", "no, start again", "start again"):
            self.registration = {}
            return "Let's start again. What is your full name?"
        if command not in ("yes", "yes please", "yes, please", "yes confirm", "yes, confirm", "confirm", "yes, that is correct", "yes that is correct", "yes, register me", "yes register me", "yeah"):
            return "Say yes to register, no to start again, or stop to cancel."
        self.registration = None
        try:
            self.patient_id = self.post("/internal/phone/register", {**details, "mobile": self.mobile})["patientId"]
        except HTTPError as error:
            error.close()
            if error.code == 409:
                return "This number may already be registered. Use your patient ID and PIN or contact reception."
            return "I could not complete registration. Please contact reception."
        except OSError:
            return "I could not confirm registration. Please contact reception before trying again."
        self.enrolling = True
        self.digits = ""
        self.first_pin = None
        return (f"You're registered. Your patient ID is {' '.join(self.patient_id)}. "
                "Use your keypad to choose a six digit PIN, then press hash. Do not say it aloud.")

    def press(self, digit):
        with self.lock:
            return self.handle_digit(digit)

    def handle_digit(self, digit):
        self.registration = None
        if self.closed or self.booking:
            return ""
        if digit == "*":
            self.enrolling = True
            self.patient_id = self.digits = ""
            self.first_pin = None
            return "After reception registers you, enter your patient ID followed by hash."
        if digit in "0123456789" and len(digit) == 1:
            if len(self.digits) < 12:
                self.digits += digit
            return ""
        if digit != "#":
            return ""
        value, self.digits = self.digits, ""
        if not self.patient_id:
            if not value:
                return "Enter your patient ID followed by hash."
            self.patient_id = value
            return ("Choose a six digit PIN followed by hash." if self.enrolling
                    else "Enter your six digit PIN followed by hash.")
        if len(value) != 6:
            return "Enter six digits followed by hash."
        if self.enrolling and self.first_pin is None:
            self.first_pin = value
            return "Enter the same PIN again followed by hash."
        if self.enrolling and self.first_pin != value:
            self.first_pin = None
            return "The PINs did not match. Choose a six digit PIN followed by hash."
        self.first_pin = None
        try:
            if not self.call_id:
                self.call_id = self.post("/v1/voice/calls", {})["callId"]
            body = {"callId": self.call_id, "patientId": self.patient_id, "pin": value}
            if self.enrolling:
                session = self.post("/internal/phone/enroll", {**body, "mobile": self.mobile})
            else:
                session = self.post("/v1/voice/verify", body)
        except HTTPError as error:
            error.close()
            self.patient_id = ""
            if error.code == 429:
                return "Too many attempts. Please contact reception."
            return "Verification failed. Check your patient ID and PIN or contact reception."
        except (OSError, ValueError, KeyError):
            self.patient_id = ""
            return "Verification unavailable. Please contact reception."
        if session["patientId"] != self.patient_id:
            raise ValueError("Unexpected patient session")
        self.booking = DemoBooking(self.port)
        self.booking.confirm_cancellation = True
        self.booking.headers["X-Swagat-Voice-Call"] = self.call_id
        self.booking.headers["Authorization"] = "Bearer " + session["accessToken"]
        if self.enrolling:
            spoken_id = " ".join(self.patient_id)
            return f"Your PIN is set. Your patient ID is {spoken_id}. " + self.booking.department_prompt()
        return "You are verified. How can I help with your appointment?"
