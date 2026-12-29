"""Synthetic directory booking for the local Exotel handset demo."""

import json
import os
import subprocess
from datetime import datetime
from dataclasses import dataclass, field
from http.client import HTTPException
from http.cookiejar import CookieJar
from urllib.parse import urlsplit
from deployed_browser_voice import NoRedirect
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener, urlopen
from uuid import uuid4


START = ("book an appointment", "book appointment", "appointment")
COMMANDS = (*START, "first", "second", "yes", "no", "repeat", "cancel")


def speak(prompt):
    # Pass the prompt through stdin, never interpolate it into PowerShell.
    script = """
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Speech
    $voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    $stream = [IO.MemoryStream]::new()
    $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
        8000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
        [System.Speech.AudioFormat.AudioChannel]::Mono)
    $voice.SetOutputToAudioStream($stream, $format)
    $voice.Speak([Console]::In.ReadToEnd())
    $voice.Dispose()
    $stream.WriteTo([Console]::OpenStandardOutput())
    """
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        input=prompt.encode("ascii"), capture_output=True, timeout=10, check=True,
    )
    if not result.stdout or len(result.stdout) % 2:
        raise ValueError("Invalid speech audio")
    return result.stdout


@dataclass(frozen=True)
class AccountBooking:
    origin: str
    password: str = field(repr=False)

    def __post_init__(self):
        url = urlsplit(self.origin)
        if (not url.hostname or url.username is not None or url.port == 0 or url.netloc.endswith(":")
                or self.origin != f"{url.scheme}://{url.netloc}" or not self.origin.isascii()
                or any(c.isspace() or c == "\\" for c in self.origin)
                or url.scheme != "https"):
            raise ValueError("Use an HTTPS origin without a path or credentials.")
        if not self.password:
            raise ValueError("Account booking requires a demo password.")


class DemoBooking:
    def __init__(self, port, caller_patient_id=None, *, account=None):
        self.port = port
        self.offered = []
        self.department = None
        self.awaiting_doctor = False
        self.doctor = None
        self.day = None
        self.caller_patient_id = caller_patient_id
        self.base = f"http://127.0.0.1:{port}/v1/"
        self.account = account
        self.directory = {}
        self.open = urlopen
        if account:
            if not caller_patient_id:
                raise ValueError("Account booking requires a mapped caller.")
            self.base = account.origin + "/patient-api/"
            self.cookies = CookieJar()
            self.open = build_opener(NoRedirect(), HTTPCookieProcessor(self.cookies)).open
        self.headers = {"Content-Type": "application/json"}
        self.prompt = ""
        self.selected = None
        self.cancellation = None
        self.cancel_choices = []
        self.confirm_cancellation = False
        self.diagnostic = None
        self.finished = False

    def request(self, path, body=None):
        if self.account and path.split("?", 1)[0] not in ("directory/doctors", "directory/departments", "slots"):
            self.verify()
        if body is None and path in self.directory:
            return self.directory[path]
        return self.send(self.base + path, body)

    def send(self, url, body):
        data = json.dumps(body).encode() if body is not None else None
        with self.open(Request(url, data, self.headers), timeout=7 if self.account else 4) as response:
            return json.load(response)

    def department_prompt(self):
        self.awaiting_doctor = True
        departments = self.request("directory/departments")
        return "We have " + ", ".join(d["name"] for d in departments) + ". Which department would you like?"

    def offer(self):
        self.selected = None
        doctors = self.request("directory/doctors")
        eligible = {row["doctorId"] for row in doctors if "emergency" not in row["departmentId"]}
        slots = [row for row in self.request("slots") if row["doctorId"] in eligible]
        departments = {row["departmentId"]: row["name"] for row in self.request("directory/departments")}
        self.slots = []
        if slots:
            doctor = next(row for row in doctors if row["doctorId"] == slots[0]["doctorId"])
            self.provider = departments[doctor["departmentId"]] + " with " + doctor["name"]
            self.slots = [slot for slot in slots if slot["doctorId"] == doctor["doctorId"]][:2]
        if not self.slots:
            self.finished = True
            return "No appointments are available. Say I need help to speak to someone."
        self.times = [
            datetime.fromisoformat(slot["startsAt"]).strftime("%B %d, %Y at %I:%M %p")
            for slot in self.slots
        ]
        first = f"{self.provider}. First, {self.times[0]}."
        if len(self.times) == 1:
            return first + " Say first to choose this time."
        return f"{first} Second, {self.times[1]}. Say first or second."

    def respond(self, phrase):
        if self.finished:
            return self.prompt if phrase == "repeat" else ""
        if not self.prompt:
            if phrase not in START:
                return ""
            self.verify()
            self.prompt = self.offer()
        elif phrase == "cancel":
            self.finished = True
            self.prompt = "No appointment was booked."
        elif self.selected is None and phrase in ("first", "second"):
            index = int(phrase == "second")
            if index < len(self.slots):
                self.selected = self.slots[index]["slotId"]
                self.prompt = (
                    f"Book {self.provider} on {self.times[index]} India time? "
                    "Say yes to book or no to choose again."
                )
        elif self.selected is not None and phrase == "no":
            self.prompt = self.offer()
        elif self.selected is not None and phrase == "yes":
            self.prompt = self.book()
        return self.prompt

    def verify(self):
        if self.account:
            if "X-CSRF-Token" in self.headers:
                return
            self.headers["Origin"] = self.account.origin
            session = self.send(self.account.origin + "/auth/login", {
                "patientId": self.caller_patient_id, "password": self.account.password, "role": "patient",
            })
            user = session["user"]
            if (user["role"] != "patient" or user["patientId"] != self.caller_patient_id
                    or user.get("passwordChangeRequired") or not session["csrfToken"] or not self.cookies):
                self.cookies.clear()
                raise ValueError("Invalid patient session.")
            self.headers["X-CSRF-Token"] = session["csrfToken"]
            return
        if "Authorization" in self.headers:
            return
        if self.caller_patient_id:
            request = Request(self.base.replace("/v1/", "/internal/demo-caller-session"),
                              json.dumps({"patientId": self.caller_patient_id}).encode(),
                              {"Authorization": "Bearer " + os.getenv("SWAGAT_SERVICE_TOKEN", "mock-service"), "Content-Type": "application/json"})
            with urlopen(request, timeout=4) as response:
                session = json.load(response)
            if session["patientId"] != self.caller_patient_id:
                raise ValueError("Wrong demo patient")
            self.headers["Authorization"] = "Bearer " + session["accessToken"]
            return
        raise ValueError("A verified patient session is required.")

    def close_account(self):
        if self.account and "X-CSRF-Token" in self.headers:
            try:
                self.send(self.account.origin + "/auth/logout", {})
            finally:
                self.cookies.clear()
                self.headers.pop("X-CSRF-Token", None)

    def confirm(self):
        self.verify()
        if self.diagnostic:
            path, body, message = self.diagnostic
            self.headers["Idempotency-Key"] = str(uuid4())
            try:
                result = self.request(path, body)
            except HTTPError as error:
                error.close()
                self.finished = False
                self.diagnostic = None
                return "I could not confirm that time. Please ask for fresh options."
            if result["review"]["status"] == "CONFIRMED" and result["scan"]["status"] == "CONFIRMED":
                self.prompt = message
            else:
                self.prompt = "I could not confirm the visit. Please check with reception."
            return self.prompt
        if self.cancellation:
            appointment = self.cancellation
            self.headers["Idempotency-Key"] = str(uuid4())
            try:
                result = self.request("appointments/" + appointment["appointmentId"] + "/cancel", {
                    "confirmedByPatient": True, "expectedSlotId": appointment["slotId"],
                })
            except HTTPError as error:
                error.close()
                self.prompt = "I could not confirm the cancellation. Please check your appointments."
                return self.prompt
            if result["status"] == "CANCELLED" and result["appointmentId"] == appointment["appointmentId"]:
                self.prompt = "Your appointment has been cancelled."
            else:
                self.prompt = "I could not confirm the cancellation. Please check your appointments."
            return self.prompt
        self.prompt = self.book(refresh=False)
        return self.prompt

    def book(self, refresh=True):
        self.headers["Idempotency-Key"] = str(uuid4())
        body = {"slotId": self.selected, "confirmedByPatient": True}
        for attempt in range(2):
            try:
                result = self.request("appointments", body)
            except HTTPError as error:
                with error:
                    unavailable = error.code == 409 and json.load(error).get("code") == "SLOT_UNAVAILABLE"
                if unavailable:
                    if not refresh:
                        self.finished = False
                        self.selected = None
                        return "That slot is no longer available. Please choose another time."
                    return "That time is no longer available. " + self.offer()
                raise
            except (OSError, HTTPException):
                if self.account:
                    # Reconcile a lost response using the same patient and slot before retrying.
                    if any(self.confirmed(row) for row in self.request("appointments")):
                        self.finished = True
                        return "Your appointment is booked."
                if attempt:
                    raise
                continue
            self.finished = True
            if self.confirmed(result):
                return "Your appointment is booked."
            return "I could not confirm the booking. Please ask for help."

    def confirmed(self, row):
        return (row["status"] == "CONFIRMED" and row["slotId"] == self.selected
                and (not self.account or row["patientId"] == self.caller_patient_id))
