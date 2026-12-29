"""Hospital appointment conversations using Sarvam and OpenAI."""

import asyncio
import base64
import json
import logging
import os
from time import monotonic
import re
from datetime import date, datetime, timezone, timedelta
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import urlopen

import io
import wave

import httpx
from demo_booking import DemoBooking, speak
from visit_navigation import reports_current_chest_symptoms
from pipecat.frames.frames import (
    InputAudioRawFrame, InputDTMFFrame, OutputAudioRawFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame,
)
from pipecat.processors.frame_processor import FrameProcessor

RATE = 8000
SESSION = {
    "instructions": (
        "You are Swagat's hospital information assistant on a test phone call. "
        "Answer briefly in the caller's language. Use the directory tool for hospital facts "
        "and doctor IDs. Use availability for open times only. Never invent facts or fees. "
        "Use the available dates returned by the hospital in India. "
        "Ask for an explicit date for relative requests. Offer at most three times at once. "
        "Say each doctor's name only once, followed by their times. Always use spoken twelve-hour times, "
        "such as two thirty in the afternoon or noon. Never use military time or say fourteen hundred hours. "
        "When the caller chooses a time already offered, use its slot ID from the conversation. "
        "Do not collect personal details, give medical advice, or claim to book anything. "
        "For unknown information, explain the limitation and suggest reception."
    ),
    "tools": [
        {"type": "function", "strict": False, "name": "directory",
         "description": "Get departments, locations, services and doctors. Optionally filter by department ID.",
         "parameters": {"type": "object", "properties": {"departmentId": {"type": "string"}}}},
        {"type": "function", "strict": False, "name": "availability",
         "description": "Get open consultation times in India for a date and optionally one doctor or department.",
         "parameters": {"type": "object", "properties": {
             "date": {"type": "string", "description": "YYYY-MM-DD"},
             "doctorId": {"type": "string"}, "departmentId": {"type": "string"},
         }, "required": ["date"]}},
    ],
}


def lookup(port, name, args, booking=None):
    def get(path, **query):
        if booking and booking.account:
            if path == "directory/doctors" and path in booking.directory:
                return [d for d in booking.directory[path] if not query or d["departmentId"] == department]
            return booking.request(path + ("?" + urlencode(query) if query else ""))
        url = f"http://127.0.0.1:{port}/v1/{path}?{urlencode(query)}"
        with urlopen(url, timeout=4) as response:
            return json.load(response)

    if name not in ("directory", "availability"):
        return {"error": "Unsupported operation"}
    department = args.get("departmentId")
    doctors = get("directory/doctors", **({"departmentId": department} if department else {}))
    if name == "availability":
        doctors = [doctor for doctor in doctors if "emergency" not in doctor["departmentId"]]
    if name == "directory":
        departments = get("directory/departments")
        return {"departments": [d for d in departments if not department or d["departmentId"] == department],
                "doctors": doctors}
    day = date.fromisoformat(args["date"])
    doctor = args.get("doctorId")
    names = {d["doctorId"]: d["name"] for d in doctors if not doctor or d["doctorId"] == doctor}
    if not names:
        return {"error": "Unmatched doctor or department. Ask for the full name and use directory IDs."}
    slots = get("slots", **({"doctorId": doctor} if doctor else {}))
    grouped = {}
    for slot in sorted(slots, key=lambda item: item["startsAt"]):
        doctor_id = slot["doctorId"]
        if doctor_id not in names or datetime.fromisoformat(slot["startsAt"]).date() != day:
            continue
        group = grouped.setdefault(doctor_id, {"doctor": names[doctor_id], "times": []})
        group["times"].append({"time": slot["startsAt"][11:16], "slotId": slot["slotId"]})
    if not grouped:
        dates = sorted({s["startsAt"][:10] for s in slots if s["doctorId"] in names})
        if dates:
            return {"requestedDate": day.isoformat(), "availableDates": dates,
                    "instruction": "Only the requested date is unavailable. Offer a listed date."}
    return list(grouped.values())


def spoken_time(value):
    hour, minute = map(int, value.split(":"))
    if hour == 12 and minute == 0:
        return "noon"
    words = ("twelve", "one", "two", "three", "four", "five", "six",
             "seven", "eight", "nine", "ten", "eleven")
    period = "in the morning" if hour < 12 else "in the afternoon" if hour < 18 else "in the evening"
    return f"{words[hour % 12]}{' thirty' if minute == 30 else ''} {period}"


def speak_times(group):
    times = [spoken_time(item["time"]) for item in group["times"][:3]]
    options = times[0] if len(times) == 1 else ", ".join(times[:-1]) + " or " + times[-1]
    return f"{group['doctor']} is available at {options}. Which time works for you?"



def requested_time(text):
    words = "twelve one two three four five six seven eight nine ten eleven".split()
    text = re.sub(r"\b(" + "|".join(words) + r")\b", lambda m: str(words.index(m[0]) or 12), text)
    text = re.sub(r"\b(\d{1,2}) thirty\b", r"\1:30", text)
    match = re.search(r"\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(a\.?\s*m|p\.?\s*m|(?:in the )?morning|(?:in the )?afternoon|(?:in the )?evening|o'clock)\b", text)
    if not match:
        match = re.search(r"\bat (\d{1,2})(?::(\d{2}))?\b", text)
    if not match:
        return None
    hour = int(match[1])
    minute = int(match[2] or 0)
    period = match[3] if match.lastindex == 3 else ""
    if hour > 23 or minute > 59:
        return None
    if hour < 13 and period:
        if period.startswith("p") or "afternoon" in period or "evening" in period:
            hour = hour % 12 + 12
        elif period.startswith("a") or "morning" in period:
            hour %= 12
    return f"{hour:02d}:{minute:02d}"


def normalize_booking(text):
    text = text.replace("twenty eighth", "28").replace("twenty-eighth", "28").replace("twenty eight", "28")
    text = text.translate(str.maketrans("०१२३४५६७८९", "0123456789"))
    for hindi, english in {
        "डॉक्टर": "doctor", "डॉ.": "doctor",
        "दिसंबर": "december", "दिसम्बर": "december", "जनवरी": "january",
        "अपॉइंटमेंट": "appointment", "बुक": "book", "तारीख": "date",
        "सुबह": "morning", "दोपहर": "afternoon", "शाम": "evening",
        "बजे": "o'clock", "पहला": "first", "पहली": "first", "दूसरा": "second",
        "तीसरा": "third", "नौ": "nine", "दस": "ten", "ग्यारह": "eleven",
        "बारह": "twelve", "साढ़े": "half", "अट्ठाईस": "28", "उनतीस": "29",
        "तीस": "30", "इकतीस": "31", "कल": "tomorrow", "परसों": "day after tomorrow",
    }.items():
        text = text.replace(hindi, " " + english + " ")
    text = re.sub(r"\b(?:subah|savere)\b", "morning", text)
    text = re.sub(r"\b(?:shaam|sham)\b", "evening", text)
    text = re.sub(r"\bdopahar\b", "afternoon", text)
    text = re.sub(r"\bbaje\b", "o'clock", text)
    text = re.sub(r"\b(?:pehla|pehli|pahla)\b", "first", text)
    text = re.sub(r"\b(?:dusra|doosra)\b", "second", text)
    text = re.sub(r"\b(?:kal)\b", "tomorrow", text)
    text = re.sub(r"\b(?:nau|noov)\b", "nine", text)
    text = re.sub(r"\b(?:das)\b", "ten", text)
    text = re.sub(r"\b(?:sade|saadhe|half)\s+(\w+)", r"\1 thirty", text)
    text = re.sub(r"\b(\d{1,2})(?:st|nd|rd|th)\b", r"\1", text)
    text = re.sub(r"\b(?:decembar|disember|disambar)\b", "december", text)
    text = re.sub(r"\b(?:athais|atthais|attais)\b", "28", text)
    return " ".join(text.split())


def booking_date(text, dates):
    """Resolve dates only against the doctor’s available calendar."""
    today = datetime.now(timezone(timedelta(hours=5, minutes=30))).date()
    if "day after tomorrow" in text:
        return today + timedelta(days=2)
    if re.search(r"\btomorrow\b", text):
        return today + timedelta(days=1)
    if re.search(r"\btoday\b", text):
        return today
    numeric = re.search(r"\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?\b", text)
    if numeric:
        day, month, year = numeric.groups()
    else:
        months = "january february march april may june july august september october november december".split()
        for number, name in enumerate(months, 1):
            month_pattern = rf"(?:{name}|{name[:3]})"
            match = re.search(rf"\b(?:{month_pattern} (\d{{1,2}})|(\d{{1,2}}) {month_pattern})(?:,? (\d{{4}}))?\b", text)
            if match:
                day, month, year = match[1] or match[2], number, match[3]
                break
        else:
            match = re.fullmatch(r"(?:on |the )?(\d{1,2})(?: (?:date|tarikh|ko|को))?", text)
            if not match:
                return None
            day, month, year = match[1], None, None
    if year:
        return date(int(year), int(month), int(day))
    matches = [d for d in dates if d.day == int(day) and (month is None or d.month == int(month))]
    if len(matches) != 1:
        raise ValueError("ambiguous date")
    return matches[0]


def directory_answer(port, command, booking):
    """Answer roster questions from the API, without creating a booking."""
    text = normalize_booking(command)
    if re.search(r"\b(?:book|cancel|reschedule|change|move|scan|report)\b", text):
        return None
    departments = re.search(r"\b(?:departments?|specialties|specialities|department list)\b|विभाग|डिपार्टमेंट", text)
    doctors = re.search(r"\b(?:doctors?|physicians?|dr)\b|डॉक्टर्स", text)
    availability = re.search(r"\b(?:slots?|available|availability|earliest|next|openings?|times?|today|tomorrow)\b|स्लॉट|उपलब्ध|समय|कब", text)
    if not (departments or doctors or availability):
        return None
    data = lookup(port, "directory", {})
    matches = [d for d in data["departments"] if d["name"].lower() in text]
    if departments and not matches and not doctors:
        return "We have " + ", ".join(d["name"] for d in data["departments"]) + ". Which department would you like?"
    selected = matches[0] if len(matches) == 1 else None
    if selected and booking:
        booking.department = selected
        booking.doctor = None
        booking.day = None
        booking.offered = []
    if not selected and booking:
        selected = booking.department
    people = [d for d in data["doctors"] if "emergency" not in d["departmentId"]]
    names = [d for d in people if re.search(r"\b" + re.escape(re.sub(r"^dr\.?\s+", "", d["name"].lower())) + r"\b", text)]
    if len(names) == 1:
        people = names
    elif selected:
        people = [d for d in people if d["departmentId"] == selected["departmentId"]]
    elif booking and booking.doctor and availability:
        people = [booking.doctor]
    elif not availability:
        return "Which department would you like to know about?"
    if not people:
        return "Please tell me the department or doctor's full name."
    if not availability:
        return "The doctors in " + selected["name"] + " are " + ", ".join(d["name"] for d in people) + "." if selected else people[0]["name"] + " is in " + next(d["name"] for d in data["departments"] if d["departmentId"] == people[0]["departmentId"]) + "."
    ids = {d["doctorId"]: d["name"] for d in people}
    with urlopen(f"http://127.0.0.1:{port}/v1/slots", timeout=4) as response:
        slots = sorted((s for s in json.load(response) if s["doctorId"] in ids), key=lambda s: s["startsAt"])
    if not slots:
        return "There are no open slots for that selection. Would you like another department?"
    dates = sorted({date.fromisoformat(s["startsAt"][:10]) for s in slots})
    try:
        day = booking_date(text, dates)
    except ValueError:
        return "Please say the full date, including the month and year."
    if not day and booking and booking.day and not re.search(r"\b(?:earliest|next)\b", text):
        day = booking.day
    if day and day not in dates:
        return f"No openings on {day:%d %B %Y}. The earliest available date is {dates[0]:%d %B %Y}."
    day = day or dates[0]
    daily = [s for s in slots if s["startsAt"][:10] == day.isoformat()]
    first = daily[0]
    if booking:
        booking.doctor = next(d for d in people if d["doctorId"] == first["doctorId"])
        booking.day = day
        booking.offered = [{"time": s["startsAt"][11:16], "slotId": s["slotId"]} for s in daily if s["doctorId"] == first["doctorId"]][:3]
    options = [spoken_time(s["startsAt"][11:16]) for s in daily if s["doctorId"] == first["doctorId"]][:3]
    return f"On {day:%d %B %Y}, {ids[first['doctorId']]} has openings at " + ", ".join(options) + ". Which time works for you?"


def consultation_request(booking, command):
    text = normalize_booking(command)
    choices = booking.offered
    ordinal = re.search(r"\b(first|second|third|1st|2nd|3rd)\b", text)
    if choices and ordinal and not re.search(r"\b(?:no|not|wrong|except|नहीं)\b", text):
        index = ("first", "second", "third", "1st", "2nd", "3rd").index(ordinal[1]) % 3
        if index < len(choices):
            return propose(booking, choices[index]["slotId"])
        return "Please choose one of the times I offered."
    if not booking.doctor and not re.search(r"\b(?:book|appointment|consultation|available|availability|doctor|dr|schedule)\b", text) and not booking.awaiting_doctor:
        return None
    doctors = [d for d in booking.request("directory/doctors") if "emergency" not in d["departmentId"]]
    departments = booking.request("directory/departments")
    matches = [d for d in departments if d["name"].lower() in text]
    if matches:
        booking.department = matches[0]
        booking.doctor = booking.day = None
        booking.offered = []
    names = [d for d in doctors if re.search(r"\b" + re.escape(re.sub(r"^dr\.?\s+", "", d["name"].lower())) + r"\b", text)]
    if len(names) == 1:
        if booking.doctor != names[0]:
            booking.offered = []
            booking.day = None
        booking.doctor = names[0]
    elif re.search(r"\b(?:doctor|dr)\b", text) and not names:
        booking.doctor = None
        booking.offered = []
        booking.day = None
    if not booking.doctor:
        if "first slot" in text:
            return None
        booking.awaiting_doctor = True
        if matches:
            names = [d["name"] for d in doctors if d["departmentId"] == matches[0]["departmentId"]]
            if names:
                return "Which doctor would you like? You can choose " + " or ".join(names) + ". Or say earliest available."
        if booking.department:
            return "Please say the doctor's name or ask for the earliest available slot."
        return booking.department_prompt()
    booking.awaiting_doctor = False
    doctor = booking.doctor
    slots = booking.request("slots?doctorId=" + doctor["doctorId"])
    dates = sorted({date.fromisoformat(s["startsAt"][:10]) for s in slots})
    if not dates:
        return f"{doctor['name']} has no open slots. Please choose another doctor."
    try:
        day = None if choices and re.fullmatch(r"\d{1,2}(?::\d{2})?", text) else booking_date(text, dates)
    except ValueError:
        return f"Please say the full date. The first available date is {dates[0]:%d %B %Y}."
    if day:
        booking.day = day
        booking.offered = []
    if not booking.day:
        return f"Which date would you like for {doctor['name']}? The first available date is {dates[0]:%d %B %Y}."
    day = booking.day
    times = [{"time": s["startsAt"][11:16], "slotId": s["slotId"]} for s in slots if s["startsAt"][:10] == day.isoformat()]
    if not times:
        booking.day = None
        booking.offered = []
        return f"No slots on {day:%d %B}. The first available date is {dates[0]:%d %B %Y}. Which date would you like?"
    group = {"doctor": doctor["name"], "times": times}
    booking.offered = times[:3]
    time = requested_time(text)
    if not time and choices and re.fullmatch(r"(?:\d{1,2}(?::\d{2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?: thirty)?", text):
        time = requested_time("at " + text)
    if time:
        if "evening" in text or "afternoon" in text:
            hour = int(time[:2])
            if hour < 12:
                time = f"{hour + 12:02d}" + time[2:]
        for item in times:
            if item["time"] == time:
                return propose(booking, item["slotId"])
        return "That time is unavailable. " + speak_times(group)
    return f"On {day:%d %B %Y}, " + speak_times(group)


def propose(booking, slot_id):
    slots = booking.request("slots")
    slot = next((s for s in slots if s["slotId"] == slot_id), None)
    if not slot:
        return "That time is unavailable. Please choose another time."
    doctor = next(d for d in booking.request("directory/doctors") if d["doctorId"] == slot["doctorId"])
    if "emergency" in doctor["departmentId"]:
        return "Emergency shifts cannot be booked. Please ask for urgent assistance."
    department = next(d for d in booking.request("directory/departments")
                      if d["departmentId"] == doctor["departmentId"])
    start = datetime.fromisoformat(slot["startsAt"])
    when = f"{start:%B %d, %Y} at {spoken_time(start.strftime('%H:%M'))}"
    booking.offered = []
    booking.selected = slot_id
    return (f"Book {department['name']} with {doctor['name']} on {when} India time? "
            "Say yes to book or no to decline.")


def cancellation_request(booking, command):
    """Resolve spoken details against this verified patient's consultations only."""
    text = normalize_booking(command)
    if re.search(r"\b(?:not|never|don't|do not|except|instead|all|both|if|or|and|how|policy|fees?)\b|नहीं|नही", text):
        booking.cancel_choices = []
        return "No appointment has been cancelled. Please specify one appointment if you want to cancel."
    rows = booking.request("appointments")
    active = [a for a in rows if a["status"] == "CONFIRMED" and a["kind"] == "CONSULTATION"]
    if not active:
        booking.cancel_choices = []
        return "You have no confirmed consultations to cancel."
    doctors = {d["doctorId"]: d["name"] for d in booking.request("directory/doctors")}
    def start(a):
        return datetime.fromisoformat(a["slot"]["startsAt"])
    def describe(a):
        when = start(a)
        return f"{doctors[a['slot']['doctorId']]} on {when:%d %B %Y} at {spoken_time(when.strftime('%H:%M'))}"
    choices = booking.cancel_choices or sorted(active, key=start)
    choices = [a for a in choices if a in active]
    ordinal = re.fullmatch(r"(?:the )?(first|second|third)(?: (?:one|appointment))?", text)
    if ordinal and booking.cancel_choices:
        index = ("first", "second", "third").index(ordinal[1])
        choices = choices[index:index + 1]
    else:
        dates = sorted({start(a).date() for a in active})
        try:
            day = booking_date(text, dates)
        except ValueError:
            return "Please tell me the date with the month, or say the doctor's name."
        if day:
            choices = [a for a in choices if start(a).date() == day]
        time = requested_time(text)
        if time:
            if ("afternoon" in text or "evening" in text) and int(time[:2]) < 12:
                time = f"{int(time[:2]) + 12:02d}" + time[2:]
            choices = [a for a in choices if start(a).strftime("%H:%M") == time]
        named = [key for key, name in doctors.items() if re.search(r"\b" + re.escape(name.split()[-1].lower()) + r"\b", text)]
        if named:
            choices = [a for a in choices if a["slot"]["doctorId"] in named]
        elif re.search(r"\b(?:doctor|dr)\b", text):
            return "Please tell me the doctor's full name."
    if not choices:
        booking.cancel_choices = []
        return "Those details do not match a confirmed appointment. No appointment was cancelled."
    if len(choices) > 1:
        booking.cancel_choices = choices
        if len(choices) > 3:
            return "You have several appointments. Which doctor or date do you mean?"
        return "Which appointment do you want to cancel? " + ". ".join(describe(a) for a in choices) + "."
    booking.cancel_choices = []
    booking.cancellation = choices[0]
    return "Cancel your appointment with " + describe(choices[0]) + " India time? Say yes to cancel or no to keep it."


def propose_cancellation(booking, args, transcript):
    booking.verify()
    doctor_id = args["doctorId"]
    time = args["time"]
    day = args.get("date")
    matches = []
    for appointment in booking.request("appointments"):
        slot = appointment["slot"]
        start = datetime.fromisoformat(slot["startsAt"])
        if (appointment["status"] == "CONFIRMED" and appointment["kind"] == "CONSULTATION" and slot["doctorId"] == doctor_id
                and start.strftime("%H:%M") == time and (not day or start.date().isoformat() == day)):
            matches.append((appointment, start))
    if not matches:
        return "I found no confirmed appointment matching those details. Please check the doctor, date and time."
    if len(matches) > 1:
        return "I found more than one matching appointment. Which date do you mean?"
    appointment, start = matches[0]
    doctor = next(d for d in booking.request("directory/doctors") if d["doctorId"] == doctor_id)
    request = transcript.casefold().strip()
    if not re.match(r"^(?:please |i (?:want|need) to |i(?:'d| would) like to )?cancel\b", request):
        return "Please say cancel followed by the appointment details."
    if re.search(r"\b(?:not|never|don't|except|or|and|if|instead)\b", request):
        return "Please specify just one appointment to cancel."
    surname = doctor["name"].split()[-1].casefold()
    if surname not in request:
        return "Please include the doctor's name in your cancellation request."
    clock = re.sub(r"[.\s]", "", request)
    expected = start.strftime("%I:%M%p").lstrip("0").lower()
    if expected not in clock and start.strftime("%H:%M") not in clock:
        return "Please repeat the cancellation request with the exact time and AM or PM."
    booking.cancellation = appointment
    if booking.confirm_cancellation:
        return (f"Cancel your appointment with {doctor['name']} on {start:%B %d, %Y} "
                f"at {spoken_time(time)} India time? Say yes to cancel or no to keep it.")
    booking.finished = True
    booking.prompt = "Please wait while I check your cancellation."
    result = booking.confirm()
    if result == "Your appointment has been cancelled.":
        booking.prompt = (f"Cancelled your appointment with {doctor['name']} on {start:%B %d, %Y} "
                          f"at {spoken_time(time)} India time.")
    return booking.prompt


def visit_proposal(booking, move_review, request=""):
    try:
        orders = booking.request("diagnostic-orders")
    except HTTPError as error:
        error.close()
        return "Please contact reception for scan scheduling."
    eligible = [order for order in orders if not order["requiresStaffFollowUp"] and
                (order["reviewNeedsReschedule"] if move_review else not order["scan"])]
    if len(eligible) != 1:
        return "Please contact reception to check your scan order." if eligible else "I found no matching scan order for this request."
    path = "diagnostic-orders/" + eligible[0]["orderId"]
    option_path = path + "/visit-options"
    doctor_name = "your doctor"
    if not move_review:
        appointments = [row for row in booking.request("appointments")
                        if row["kind"] == "CONSULTATION" and row["status"] == "CONFIRMED"
                        and datetime.fromisoformat(row["slot"]["startsAt"]) > datetime.now(timezone.utc)]
        if appointments:
            doctors = {d["doctorId"]: d["name"] for d in booking.request("directory/doctors")}
            named = [row for row in appointments if doctors[row["slot"]["doctorId"]].split()[-1].casefold() in request.casefold()]
            if named:
                appointments = named
            if len(appointments) != 1:
                return "Which doctor's appointment should I keep? Please tell me the doctor and date."
            appointment = appointments[0]
            doctor_name = doctors[appointment["slot"]["doctorId"]]
            option_path += "?" + urlencode({"appointmentId": appointment["appointmentId"]})
        elif re.search(r"\b(?:existing|already|before|my appointment|keep)\b", request):
            return "I found no confirmed doctor appointment to link. Please check with reception."
    choices = booking.request(option_path)
    if not choices:
        return "No suitable scan time fits before that appointment. Please contact reception." if not move_review else "No suitable times are available. Please contact reception."
    choice = choices[0]
    scan, review = choice["scan"], choice["review"]
    def when(value):
        time = datetime.fromisoformat(value).astimezone(timezone(timedelta(hours=5, minutes=30)))
        return f"{time:%B %d, %Y} at {spoken_time(time.strftime('%H:%M'))}"
    ready = when(choice["expectedReadyAt"])
    if move_review:
        body = {"slotId": review["slotId"], "confirmedByPatient": True}
        if choice.get("approvalId"):
            body["approvalId"] = choice["approvalId"]
        booking.diagnostic = (path + "/review/reschedule", body, "Your review has moved. Your scan is unchanged.")
        return (f"Your report is expected on {ready}. Move only the doctor review to {when(review['startsAt'])}? "
                "Say yes to change it or no to keep it.")
    body = {"scanSlotId": scan["slotId"], "reviewSlotId": review["slotId"],
            "expectedReadyAt": choice["expectedReadyAt"], "confirmedByPatient": True}
    if choice.get("existingAppointmentId"):
        body["existingAppointmentId"] = choice["existingAppointmentId"]
        booking.diagnostic = (path + "/book", body, "Your scan is booked. Your doctor appointment is unchanged.")
        return (f"I can book your scan on {when(scan['startsAt'])}. Your report is expected on {ready}. "
                f"Your appointment with {doctor_name} on {when(review['startsAt'])} stays the same. "
                "Say yes to book just the scan or no to decline.")
    booking.diagnostic = (path + "/book", body, "Your scan and review are booked.")
    return (f"At the Diagnostic Centre, I can offer a scan on {when(scan['startsAt'])} and a doctor review "
            f"on {when(review['startsAt'])}. Your report is expected on {ready}. Say yes to book both or no to decline.")


def account_session(booking, language):
    """Expose only the current patient's consultation choices, never credentials or account IDs."""
    today = datetime.now(timezone(timedelta(hours=5, minutes=30))).date()
    instructions = SESSION["instructions"].replace(
        "Ask for an explicit date for relative requests.",
        "Resolve relative dates in India using today's date. Ask only if the intended day is ambiguous.",
    ) + (
        f" Today in India is {today}. Interpret intent in the caller's language ({language}), including "
        "mixed languages, fragments, synonyms and follow-ups. Use the whole conversation. "
        "For a consultation use directory and availability; resolve relative dates using today. "
        "For scan or imaging questions and bookings use scan_visit, never consultation tools. "
        "Use action status for questions and book for a request to schedule. Use previous answers "
        "to resolve dates and times; avoid asking the caller to repeat. Do not promise a scan without an order. "
        "When the caller chooses a slot, use propose_booking with its exact slot ID. "
        "For cancellation or existing bookings, first use my_consultations, never availability. "
        "Set cancel_single only if the caller explicitly wants to cancel their sole visit without further conditions. "
        "For a cancellation request, if there is only one matching consultation, immediately use "
        "propose_cancellation with its choice number. If several match, ask only what distinguishes "
        "them. Remember answers across turns and use their choice number once unambiguous. "
        "Never ask for a doctor, department, date or time already known. Never read IDs aloud. "
        "The system reads back the exact appointment and handles confirmation. A proposal is not a change. "
        "Never claim success without a confirmed result. Do not invent a registration or transfer. "
        "If the caller asks for help, a person, a nurse, a supervisor, or describes urgency, "
        "use request_staff in any language. Prioritize this over other tasks. "
        "Do not escalate a routine question like help choosing a date unless they want a person."
    )
    if booking.directory:
        # The public roster is stable for one call. Never cache slots or patient records.
        roster = {d["departmentId"]: {"name": d["name"], "location": d.get("location"),
                  "doctors": []} for d in booking.directory["directory/departments"]}
        for doctor in booking.directory["directory/doctors"]:
            if doctor["departmentId"] in roster:
                roster[doctor["departmentId"]]["doctors"].append([doctor["doctorId"], doctor["name"]])
        instructions += (" For roster and location questions use this public directory directly. "
                         "Use the live availability tool for times. " + json.dumps(roster, ensure_ascii=False))
    availability = {**SESSION["tools"][1], "parameters": {
        **SESSION["tools"][1]["parameters"], "properties": {
            **SESSION["tools"][1]["parameters"]["properties"],
            "offer_times": {"type": "boolean", "description": "True only for a general request for the first three times for one doctor, with no time or other constraints."},
        }}}
    tools = [SESSION["tools"][0], availability, {
        "type": "function", "name": "request_staff",
        "description": "Ask reception for a human. Use urgent for time-sensitive help and emergency for immediate danger.",
        "parameters": {"type": "object", "properties": {
            "priority": {"type": "string", "enum": ["routine", "urgent", "emergency"]}},
            "required": ["priority"]},
    }, {
        "type": "function", "name": "scan_visit",
        "description": "Check this patient's scan order or propose a scan and linked doctor review. "
                       "Only include filters the caller requested. A proposal needs separate confirmation.",
        "parameters": {"type": "object", "properties": {
            "action": {"type": "string", "enum": ["status", "book"]},
            "date": {"type": "string", "description": "Optional scan date in India, YYYY-MM-DD"},
            "time": {"type": "string", "description": "Optional scan time in India, HH:MM"},
        }, "required": ["action"]},
    }, {
        "type": "function", "name": "my_consultations",
        "description": "List the signed-in patient's confirmed consultations and their choice numbers.",
        "parameters": {"type": "object", "properties": {
            "cancel_single": {"type": "boolean", "description": "Propose cancellation immediately if exactly one confirmed visit exists and it is the requested visit."}}},
    }, {
        "type": "function", "name": "propose_cancellation",
        "description": "Read back one confirmed consultation for cancellation, only when requested.",
        "parameters": {"type": "object", "properties": {"choice": {"type": "integer"}},
                       "required": ["choice"]},
    }, {
        "type": "function", "name": "propose_booking",
        "description": "Read back one chosen available slot for confirmation.",
        "parameters": {"type": "object", "properties": {"slotId": {"type": "string"}},
                       "required": ["slotId"]},
    }]
    if booking.selected or booking.cancellation or booking.diagnostic:
        instructions += (
            f" The current pending readback is: {booking.prompt} Interpret the latest reply in context. "
            "Call decide_proposal with confirm only for clear, unconditional agreement to this action. "
            "Use decline for a rejection, unclear for uncertainty, and repeat for a request to hear it again. "
            "For a different request, use decline before starting a new proposal. Never infer consent."
        )
        tools.append({
            "type": "function", "name": "decide_proposal",
            "description": "Classify the caller's response to the pending readback in any supported language.",
            "parameters": {"type": "object", "properties": {
                "decision": {"type": "string", "enum": ["confirm", "decline", "unclear", "repeat"]}},
                "required": ["decision"]},
        })
    return {"instructions": instructions, "tools": tools, "parallel_tool_calls": False}


def account_scan(booking, args):
    booking.verify()
    orders = booking.request("diagnostic-orders")
    if not orders:
        return "I found no scan order on your account. Please ask reception to check your order."
    if len(orders) != 1:
        return "There are several scan orders. Please contact reception to choose the right one."
    order = orders[0]
    if order.get("requiresStaffFollowUp") or order.get("reviewNeedsReschedule"):
        return "Your scan or review needs staff follow-up. Please contact reception."

    def when(slot):
        start = datetime.fromisoformat(slot["startsAt"]).astimezone(timezone(timedelta(hours=5, minutes=30)))
        return f"{start:%d %B %Y} at {spoken_time(start.strftime('%H:%M'))}"

    if order.get("scan"):
        if order["scan"]["status"] != "CONFIRMED":
            return "This scan order needs a check by reception before it can be booked."
        visits = {row["appointmentId"]: row for row in booking.request("appointments")}
        scan = visits.get(order["scan"]["appointmentId"])
        review = visits.get((order.get("review") or {}).get("appointmentId"))
        reply = "Your scan is already confirmed"
        if scan:
            reply += " for " + when(scan["slot"])
        if review and review["status"] == "CONFIRMED":
            reply += ". Your doctor review is on " + when(review["slot"])
        return reply + " India time." if scan or review else reply + "."
    if args.get("action") != "book":
        return "You have a scan order awaiting booking. Would you like to schedule it?"
    path = "diagnostic-orders/" + order["orderId"]
    options = booking.request(path + "/visit-options")
    day, clock = args.get("date"), args.get("time")
    choices = [row for row in options
               if (not day or row["scan"]["startsAt"][:10] == day)
               and (not clock or row["scan"]["startsAt"][11:16] == clock)]
    if not choices:
        return "I found no matching scan and review times. Would you like to try another date?"
    choice = choices[0]
    scan, review = choice["scan"], choice["review"]
    body = {"scanSlotId": scan["slotId"], "reviewSlotId": review["slotId"],
            "expectedReadyAt": choice["expectedReadyAt"], "confirmedByPatient": True}
    booking.diagnostic = (path + "/book", body, "Your scan and doctor review are booked.")
    booking.prompt = (f"I can book your scan on {when(scan)} and your doctor review on "
                      f"{when(review)}, India time. Shall I book both?")
    return booking.prompt


def account_consultations(booking):
    booking.verify()
    rows = booking.request("appointments")
    booking.cancel_choices = sorted(
        (row for row in rows if row["status"] == "CONFIRMED" and row.get("kind") == "CONSULTATION"
         and row["patientId"] == booking.caller_patient_id),
        key=lambda row: row["slot"]["startsAt"],
    )
    if not booking.cancel_choices:
        return []
    doctors = {d["doctorId"]: d for d in booking.request("directory/doctors")}
    departments = {d["departmentId"]: d["name"] for d in booking.request("directory/departments")}
    choices = []
    for number, row in enumerate(booking.cancel_choices, 1):
        doctor = doctors[row["slot"]["doctorId"]]
        choices.append({"choice": number, "doctor": doctor["name"],
                        "department": departments[doctor["departmentId"]],
                        "startsAt": row["slot"]["startsAt"]})
    return choices


def account_cancellation(booking, choice):
    if type(choice) is not int or not 1 <= choice <= len(booking.cancel_choices):
        return "Please check the confirmed appointments again before choosing one."
    row = booking.cancel_choices[choice - 1]
    doctor = next(d for d in booking.request("directory/doctors") if d["doctorId"] == row["slot"]["doctorId"])
    start = datetime.fromisoformat(row["slot"]["startsAt"])
    booking.cancellation = row
    booking.prompt = (f"Would you like to cancel your appointment with {doctor['name']} on "
                      f"{start:%d %B %Y} at {spoken_time(start.strftime('%H:%M'))} India time?")
    return booking.prompt


def explicit_consent(transcript, booking):
    # A model classification alone cannot authorize a booking or cancellation.
    text = re.sub(r"[,.!?।]+", " ", transcript.casefold())
    text = " ".join(text.split())
    if booking.cancellation:
        if text in ("yes cancel it", "yes please cancel", "हाँ रद्द कर दो"):
            return True
    elif text in ("yes book it", "yes please book it", "yes book it please", "हाँ बुक कर दो", "हां बुक कर दो"):
        return True
    return bool(re.fullmatch(
        r"yes(?: please| confirm| go ahead)?|confirm|go ahead|please confirm|"
        r"हाँ|हां|जी हाँ|जी हां|हाँ जी|हां जी|"
        r"haan(?: ji| kar do)?|ha ji", text,
    ))


def account_decision(booking, decision):
    if not (booking.selected or booking.cancellation or booking.diagnostic):
        return "There is no pending change to confirm."
    if decision == "repeat":
        return booking.prompt
    if decision not in ("confirm", "decline"):
        return "I have not made any changes. " + booking.prompt
    if decision == "decline":
        reply = "Your appointment is still confirmed." if booking.cancellation else "No changes were made."
    else:
        reply = booking.confirm()
    booking.selected = booking.cancellation = booking.diagnostic = None
    booking.cancel_choices = []
    booking.offered = []
    booking.finished = False
    booking.prompt = ""
    return reply


async def converse(client, key, port, history, booking=None, language="en-IN", request_help=None):
    session = SESSION
    account = booking and booking.account
    if account:
        session = account_session(booking, language)
    elif booking:
        session = {**SESSION, "instructions": SESSION["instructions"] +
            " Help the caller book a consultation. Ask for the department and date, then check availability. "
            " For cancellation, resolve the doctor's ID using directory and ask for the exact time if missing. "
            "The phone system handles cancellation confirmation. Do not offer a new booking. "
            "Use propose_cancellation only for an explicit cancellation request. Never use availability for cancellation. "
            "If the date is ambiguous, ask for it. Never claim a cancellation succeeded yourself. "
            "When the caller chooses one specific slot, call propose_booking with its exact slotId. "
            "Never read IDs aloud. The phone system handles confirmation.",
            "tools": [*SESSION["tools"], {
                "type": "function", "name": "propose_booking", "strict": False,
                "description": "Request a spoken confirmation for a selected available slot.",
                "parameters": {"type": "object", "properties": {"slotId": {"type": "string"}},
                               "required": ["slotId"]},
            }, {
                "type": "function", "name": "propose_cancellation", "strict": False,
                "description": "Identify one matching confirmed appointment on an explicit cancellation request.",
                "parameters": {"type": "object", "properties": {
                    "doctorId": {"type": "string"}, "time": {"type": "string", "description": "HH:MM in India, 24-hour format"},
                    "date": {"type": "string", "description": "YYYY-MM-DD if provided"},
                }, "required": ["doctorId", "time"]},
            }]}
    transcript = history[-1]["content"]
    model = os.getenv("SWAGAT_OPENAI_MODEL", "gpt-6-luna") if account else "gpt-4.1-mini"
    for _ in range(6):
        response = await client.post("https://api.openai.com/v1/responses",
            headers={"Authorization": "Bearer " + key},
            json={**session, "model": model, "store": False, "input": history,
                  **({"reasoning": {"effort": "none"}} if model == "gpt-6-luna" else {})})
        response.raise_for_status()
        items = response.json()["output"]
        history.extend(items)
        calls = [item for item in items if item["type"] == "function_call"]
        if not calls:
            return " ".join(part["text"] for item in items if item["type"] == "message"
                            for part in item["content"] if part["type"] == "output_text")
        for call in calls:
            args = json.loads(call["arguments"])
            if account and call["name"] == "request_staff":
                priority = args.get("priority")
                if priority not in ("routine", "urgent", "emergency"):
                    raise ValueError("Unknown staff request priority.")
                booking.selected = booking.cancellation = booking.diagnostic = None
                booking.prompt = ""
                sent = bool(request_help and await request_help(priority))
                reply = ("I notified reception. Please stay on the line while we connect you to a nurse."
                         if sent else "I could not reach reception. Please contact the hospital directly.")
                if priority == "emergency":
                    reply = "If someone is in immediate danger, call one one two now. Do not wait for a nurse. " + (
                        "I alerted reception." if sent else "I could not reach reception.")
                history.append({"type": "function_call_output", "call_id": call["call_id"], "output": reply})
                history.append({"role": "assistant", "content": reply})
                return reply
            if account and call["name"] == "my_consultations":
                choices = await asyncio.to_thread(account_consultations, booking)
                history.append({"type": "function_call_output", "call_id": call["call_id"],
                                "output": json.dumps(choices)})
                if (args.get("cancel_single") is True and len(choices) == 1 and language == "en-IN"
                        and not (booking.selected or booking.cancellation or booking.diagnostic)):
                    reply = await asyncio.to_thread(account_cancellation, booking, 1)
                    history.append({"role": "assistant", "content": reply})
                    return reply
                continue
            if account and call["name"] in ("scan_visit", "propose_booking", "propose_cancellation", "decide_proposal"):
                if len(calls) != 1:
                    raise ValueError("Expected one operation.")
                if call["name"] == "decide_proposal" and not any(t["name"] == "decide_proposal" for t in session["tools"]):
                    reply = "There is no pending change to confirm."
                elif call["name"] == "decide_proposal":
                    decision = args.get("decision")
                    if decision == "confirm" and not explicit_consent(transcript, booking):
                        decision = "unclear"
                    reply = await asyncio.to_thread(account_decision, booking, decision)
                elif booking.selected or booking.cancellation or booking.diagnostic:
                    reply = "Please finish the pending request first. " + booking.prompt
                elif call["name"] == "scan_visit":
                    reply = await asyncio.to_thread(account_scan, booking, args)
                elif call["name"] == "propose_cancellation":
                    reply = await asyncio.to_thread(account_cancellation, booking, args.get("choice"))
                else:
                    reply = await asyncio.to_thread(propose, booking, args["slotId"])
                    booking.prompt = reply
                history.append({"type": "function_call_output", "call_id": call["call_id"], "output": reply})
                history.append({"role": "assistant", "content": reply})
                return reply
            if booking and call["name"] in ("propose_booking", "propose_cancellation") and len(calls) == 1:
                if call["name"] == "propose_cancellation":
                    reply = await asyncio.to_thread(propose_cancellation, booking, args, transcript)
                else:
                    reply = await asyncio.to_thread(propose, booking, args["slotId"])
                history.append({"type": "function_call_output", "call_id": call["call_id"], "output": reply})
                return reply
            result = await asyncio.to_thread(lookup, port, call["name"], args, booking)
            history.append({"type": "function_call_output", "call_id": call["call_id"],
                            "output": json.dumps(result)})
            if not account and call["name"] == "availability" and isinstance(result, dict) and result.get("availableDates"):
                first = date.fromisoformat(result["availableDates"][0])
                return f"No openings on that date. The first available date is {first:%d %B %Y}. Would that work?"
            if (language == "en-IN" and call["name"] == "availability" and len(calls) == 1
                    and isinstance(result, list) and len(result) == 1
                    and (not account or (args.get("doctorId") and args.get("offer_times") is True))):
                if booking:
                    booking.offered = result[0]["times"][:3]
                reply = speak_times(result[0])
                if account:
                    day = date.fromisoformat(args["date"])
                    reply = f"On {day:%d %B}, " + reply
                history.append({"role": "assistant", "content": reply})
                return reply
    return "Please contact reception for assistance."


BOOKING_OPENERS = {
    "en-IN": (
        r"(?:can you |could you |please )?(?:help me (?:to )?)?(?:book|schedule) (?:a |an |my )?(?:doctor(?:['’]s)? )?appointment"
        r"|(?:i (?:want|need|would like) to|i['’]d like to) (?:book|schedule) (?:an? |my )?(?:doctor(?:['’]s)? )?appointment",
        "Of course. Which doctor or department would you like, and what day works for you?",
    ),
    "hi-IN": (
        r"(?:क्या आप )?मुझे डॉक्टर से मिलने का समय लेने में मदद कर सकते हैं"
        r"|मुझे डॉक्टर से मिलने का समय चाहिए|मुझे डॉक्टर से मिलना है|मुझे डॉक्टर से मिलने का समय लेना है",
        "ज़रूर। आप किस डॉक्टर या विभाग में जाना चाहते हैं, और किस दिन?",
    ),
    "hinglish": (
        r"मुझे (?:डॉक्टर का )?अपॉइंटमेंट बुक करना है(?: क्या आप हेल्प कर सकते हैं)?"
        r"|(?:mujhe )?(?:doctor ka )?appointment book karna hai",
        "ज़रूर। किस डॉक्टर या डिपार्टमेंट के लिए अपॉइंटमेंट चाहिए, और किस दिन?",
    ),
}


def booking_opener(transcript):
    # Match only a complete, generic opening. Details and corrections stay with the model.
    text = re.sub(r"[,।?!]+", " ", transcript.casefold()).strip(" .")
    text = re.sub(r"^(?:hi|hello|हेलो|नमस्ते)\s+", "", text)
    text = re.sub(r"^i was wondering\s+", "", text)
    text = " ".join(text.split())
    for name, (pattern, _) in BOOKING_OPENERS.items():
        if re.fullmatch(pattern, text):
            return name
    return None


async def prepare_openers(client, sarvam):
    prompts = {}
    for name, (_, text) in BOOKING_OPENERS.items():
        try:
            prompts[name] = await synthesize(client, sarvam, text, "en-IN" if name == "en-IN" else "hi-IN")
        except (httpx.HTTPError, ValueError, KeyError, IndexError, wave.Error, EOFError):
            logging.getLogger("uvicorn.error").warning("Could not prepare %s booking prompt", name)
    return prompts


async def turn(client, sarvam, key, port, history, pcm, booking=None, request_help=None, pin_mode=False,
               emergency=None, keypad=None, stream_reply=None, openers=None, preparing=None):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as audio:
        audio.setparams((1, 2, RATE, 0, "NONE", ""))
        audio.writeframes(pcm)
    headers = {"api-subscription-key": sarvam}
    response = await client.post("https://api.sarvam.ai/speech-to-text", headers=headers,
        files={"file": ("call.wav", buffer.getvalue(), "audio/wav")},
        data={"model": "saaras:v4", "language_code": "unknown"})
    response.raise_for_status()
    transcript = response.json()["transcript"].strip()
    if not transcript:
        if booking and booking.account:
            return await synthesize(client, sarvam, "Please say that again.")
        return b""
    command = transcript.lower().strip(" .!?")
    if reports_current_chest_symptoms(transcript):
        if keypad:
            keypad.registration = None
            keypad.closed = True
        if booking:
            booking.selected = booking.cancellation = booking.diagnostic = None
        queued = request_help and await request_help("emergency")
        reply = "For chest pain now, call local emergency services immediately. Do not wait for a nurse."
        if queued:
            reply += " I have also requested urgent staff assistance."
        return await synthesize(client, sarvam, reply)
    if (not re.search(r"\b(?:not an emergency|no emergency|emergency department|emergency room)\b", command)
            and re.search(r"\b(?:emergency|ambulance|cannot breathe|can.t breathe|not breathing|unconscious)\b", command)):
        if keypad:
            keypad.registration = None
            keypad.closed = True
        if booking:
            booking.selected = booking.cancellation = booking.diagnostic = None
        if booking and booking.account:
            sent = bool(request_help and await request_help("emergency"))
            notice = "I alerted reception." if sent else "I could not reach reception."
            return await synthesize(client, sarvam, "If someone is in immediate danger, call one one two now. Do not wait for a nurse. " + notice)
        if emergency:
            await emergency()
        return await synthesize(client, sarvam, "If someone is in immediate danger, call one one two now. Do not wait for a nurse.")
    if keypad and re.search(r"\d(?:[ -]*\d){5}", transcript):
        return await synthesize(client, sarvam, "Please use the keypad for private details.")
    if keypad and not booking:
        if keypad.registration is not None or (not keypad.patient_id and re.search(
                r"\b(?:new patient|register|registration|first visit|first time)\b", command)):
            reply = await asyncio.to_thread(keypad.register, transcript)
            return await synthesize(client, sarvam, reply)
        if keypad.patient_id:
            return await synthesize(client, sarvam, "Please use your keypad to enter your six digit PIN followed by hash.")
    history.append({"role": "user", "content": transcript})
    if booking and booking.account:
        language = response.json().get("language_code") or "en-IN"
        if (openers and len(history) == 1 and not
                (booking.selected or booking.cancellation or booking.diagnostic or booking.prompt)):
            name = booking_opener(transcript)
            if name in openers:
                history.append({"role": "assistant", "content": BOOKING_OPENERS[name][1]})
                return openers[name]
        if preparing:
            await asyncio.shield(preparing)
        reply = await converse(client, key, port, history, booking, language, request_help)
        if stream_reply:
            return await stream_reply(reply or "Please ask that again.", language)
        return await synthesize(client, sarvam, reply or "Please ask that again.", language)
    if pin_mode and not booking and re.search(r"\b(?:forgot|forgotten|lost|recover|reset)\b", command):
        if request_help and await request_help("patient access recovery"):
            reply = "I have requested staff assistance. Please stay on the line."
        else:
            reply = "Please contact reception to recover your patient ID or reset your PIN."
    elif request_help and re.fullmatch(
        r"(?:please )?(?:i need help|(?:can you |please )?(?:connect|transfer) me to (?:a |the )?nurse|"
        r"(?:i want to |can i |i would like to )?(?:speak|talk) (?:to|with) (?:a |the )?nurse|i need a nurse)(?: please)?",
        command,
    ):
        if booking:
            booking.selected = booking.cancellation = booking.diagnostic = None
        if await request_help("i need a person"):
            reply = "I have requested a nurse. Please stay on the line."
        else:
            reply = "I could not reach the nurse queue. Please contact reception."
    elif pin_mode and not booking and re.search(r"\b(?:book|cancel|reschedule|my appointment)\b", command):
        reply = "Enter your patient ID followed by hash, then your six digit PIN followed by hash."
    elif booking and booking.confirm_cancellation and not booking.cancellation and (
            re.search(r"\b(?:cancel|cancellation|radd)\b|रद्द|कैंसल|कैंसिल", command)
            or booking.cancel_choices):
        booking.finished = False
        booking.selected = booking.diagnostic = None
        reply = await asyncio.to_thread(cancellation_request, booking, command)
        history.clear()
    elif booking and booking.finished and re.fullmatch(r"(?:yes|yes please|confirm|हाँ|हां|haan)", command):
        reply = booking.prompt
    elif booking and (booking.selected or booking.cancellation or booking.diagnostic):
        if (booking.cancellation and command in ("yes, cancel it", "yes please cancel", "yes, please cancel", "हाँ रद्द कर दो")) or re.fullmatch(r"(?:yes|yeah|yep|confirm|yes please|yes, please|yes confirm|yes, confirm|yes,? book it|haan ji|ha ji|haan kar do|हाँ जी|हाँ बुक कर दो|हां बुक कर दो|जी हां|yes,? (?:please )?(?:book it|confirm it|go ahead|that.s correct|that is correct)|please confirm|go ahead|haan|हाँ|हां|जी हाँ)", command):
            booking.finished = True
            booking.prompt = "Please wait while I check your booking."
            reply = await asyncio.to_thread(booking.confirm)
            if booking.finished:
                booking.selected = booking.cancellation = booking.diagnostic = None
                booking.offered = []
                booking.doctor = booking.day = booking.department = None
                booking.awaiting_doctor = False
        elif command in ("नहीं", "नही", "nahi", "nahin") or re.search(r"\b(?:no|nope|cancel|stop|decline|don.t|do not|wrong|change)\b", command):
            if booking.cancellation:
                reply = "Your appointment is still confirmed."
            elif booking.diagnostic:
                reply = "No changes were made to your visit."
            else:
                reply = "No appointment was booked. Please tell me which time you would like."
            booking.cancellation = booking.diagnostic = booking.selected = None
        else:
            reply = "Please say yes to confirm or no to decline. I have not made any changes yet."
        history.append({"role": "assistant", "content": reply})
    elif booking and re.search(r"\b(?:scan|imaging|review|report)\b", command) and re.search(r"\b(?:book|schedule|reschedule|move|change)\b", command):
        reply = await asyncio.to_thread(visit_proposal, booking, bool(re.search(r"\b(?:reschedule|move|change)\b", command)), command)
    else:
        if booking and booking.finished:
            booking.finished = False
            history.clear()
        reply = await asyncio.to_thread(directory_answer, port, command, booking)
        if not reply and booking and not re.search(r"\b(?:cancel|reschedule|change|scan|report|review|move)\b", command):
            reply = await asyncio.to_thread(consultation_request, booking, command)
        if reply:
            history.append({"role": "assistant", "content": reply})
        else:
            reply = await converse(client, key, port, history, booking, response.json().get("language_code") or "en-IN")
    return await synthesize(client, sarvam, reply, response.json().get("language_code") or "en-IN")


async def stream_speech(client, sarvam, reply, language, push_audio):
    """Buffer the start of the reply so irregular provider chunks do not interrupt playback."""
    block_size = RATE * 2 // 10
    low_latency = os.getenv("SWAGAT_LOW_LATENCY") == "1"
    first_chunk = None
    buffered = bytearray()
    sent = False
    try:
        async with client.stream("POST", "https://api.sarvam.ai/text-to-speech/stream",
                headers={"api-subscription-key": sarvam},
                json={"text": reply, "model": "bulbul:v3", "speaker": "shubh",
                      "target_language_code": language, "speech_sample_rate": RATE,
                      "output_audio_codec": "linear16"}) as response:
            response.raise_for_status()
            if not response.headers.get("content-type", "").startswith("audio/pcm"):
                raise ValueError("Unexpected speech stream format")
            async for chunk in response.aiter_bytes():
                if first_chunk is None:
                    first_chunk = monotonic()
                buffered.extend(chunk)
                size = len(buffered) // block_size * block_size
                # Only shorten the initial buffer when audio is arriving faster than playback.
                fast_start = low_latency and size >= 3 * block_size and monotonic() - first_chunk < 0.15
                if size and (sent or fast_start or size >= 6 * block_size):
                    await push_audio(bytes(buffered[:size]))
                    del buffered[:size]
                    sent = True
            if buffered:
                await push_audio(bytes(buffered) + bytes(-len(buffered) % block_size))
                sent = True
    except (httpx.HTTPError, ValueError) as error:
        if isinstance(error, httpx.HTTPStatusError) and error.response.status_code == 402:
            raise
        if sent:
            raise
    if not sent:
        return await synthesize(client, sarvam, reply, language)
    return b""


async def synthesize(client, sarvam, reply, language="en-IN"):
    response = await client.post("https://api.sarvam.ai/text-to-speech", headers={"api-subscription-key": sarvam},
        json={"text": reply, "model": "bulbul:v3", "speaker": "shubh",
              "target_language_code": language,
              "speech_sample_rate": RATE, "output_audio_codec": "wav"})
    response.raise_for_status()
    with wave.open(io.BytesIO(base64.b64decode(response.json()["audios"][0])), "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) != (1, 2, RATE):
            raise ValueError("Unexpected speech format")
        return audio.readframes(audio.getnframes())


class VoiceDirectory(FrameProcessor):
    def __init__(self, key, sarvam, port, demo_booking=False, request_help=None, patient_id=None, keypad=None,
                 emergency=None, account=None, openers=None):
        super().__init__()
        self.key = key
        self.sarvam = sarvam
        self.port = port
        self.booking = DemoBooking(port, patient_id, account=account) if demo_booking and keypad is None else None
        self.request_help = request_help
        self.keypad = keypad
        self.emergency = emergency
        self.urgent = False
        self.history = []
        self.audio = bytearray()
        self.speaking = False
        self.pending = None
        self.preparing = None
        self.openers = openers
        self.voice_unavailable = False
        self.finish_call = None
        self.client = httpx.AsyncClient(timeout=12, trust_env=False)

    async def prepare_account(self):
        try:
            paths = ("directory/doctors", "directory/departments")
            rows = await asyncio.gather(*(asyncio.to_thread(self.booking.request, path) for path in paths))
            self.booking.directory = dict(zip(paths, rows))
        except (OSError, ValueError, KeyError, TypeError):
            # Fall back to the normal live directory lookup.
            return

    async def process_frame(self, frame, direction):
        await super().process_frame(frame, direction)
        if self.voice_unavailable and isinstance(frame, (
                InputAudioRawFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)):
            return
        if self.urgent and isinstance(frame, (InputAudioRawFrame, InputDTMFFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)):
            return
        if isinstance(frame, InputDTMFFrame) and self.keypad:
            if self.pending:
                await self.cancel_task(self.pending)
                self.pending = None
            self.audio.clear()
            self.speaking = False
            try:
                reply = await asyncio.to_thread(self.keypad.press, frame.button.value)
            finally:
                if self.keypad.pending_digits:
                    self.keypad.pending_digits -= 1
            self.booking = self.keypad.booking
            if self.booking:
                self.history.clear()
            if reply:
                self.pending = self.create_task(self.prompt(reply))
            return
        if self.keypad and self.keypad.private_entry:
            if isinstance(frame, (InputAudioRawFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)):
                self.audio.clear()
                self.speaking = False
                return
        await self.push_frame(frame, direction)
        if isinstance(frame, VADUserStartedSpeakingFrame):
            if self.pending:
                await self.cancel_task(self.pending)
            self.speaking = True
        elif isinstance(frame, InputAudioRawFrame):
            self.audio.extend(frame.audio)
            if not self.speaking:
                del self.audio[:-RATE]
            elif len(self.audio) > RATE * 60:
                self.audio.clear()
        elif isinstance(frame, VADUserStoppedSpeakingFrame) and self.speaking:
            self.speaking = False
            self.pending = self.create_task(self.answer(bytes(self.audio)))
            self.audio.clear()

    async def prompt(self, text):
        try:
            audio = await synthesize(self.client, self.sarvam, text)
            await self.push_frame(OutputAudioRawFrame(audio, RATE, 1))
        except (httpx.HTTPError, ValueError, KeyError, IndexError, wave.Error, EOFError):
            await self.push_error("Voice service unavailable", fatal=True)

    async def answer(self, pcm):
        history = self.history.copy()
        started = monotonic()
        first_audio = True
        account = self.booking and self.booking.account

        async def push_audio(data):
            nonlocal first_audio
            if first_audio and account:
                logging.getLogger("uvicorn.error").info("Account first audio in %.0f ms", (monotonic() - started) * 1000)
                first_audio = False
            await self.push_frame(OutputAudioRawFrame(data, RATE, 1))

        async def stream_reply(reply, language):
            return await stream_speech(self.client, self.sarvam, reply, language, push_audio)

        async def urgent():
            self.urgent = True

        try:
            options = dict(stream_reply=stream_reply, openers=self.openers, preparing=self.preparing) if account else {}
            audio = await turn(self.client, self.sarvam, self.key, self.port, history, pcm,
                               self.booking, self.request_help, self.keypad is not None, urgent, self.keypad,
                               **options)
            self.history = history
            if audio:
                await push_audio(audio)
        except (OSError, httpx.HTTPError, ValueError, KeyError, TypeError, IndexError, StopIteration, wave.Error, EOFError) as error:
            if account:
                status = getattr(error, "code", None)
                if isinstance(error, httpx.HTTPStatusError):
                    status = error.response.status_code
                service = error.request.url.host if isinstance(error, httpx.HTTPStatusError) else "portal"
                logging.getLogger("uvicorn.error").warning("Account turn failed: %s %s %s", service, type(error).__name__, status)
                if status == 402 and service == "api.sarvam.ai":
                    self.voice_unavailable = True
                    message = "The voice service is temporarily unavailable. Please contact reception for help."
                    audio = await asyncio.to_thread(speak, message)
                    await push_audio(audio + bytes(RATE))
                    if self.finish_call:
                        await self.finish_call()
                    return
                message = "I could not complete that request. Please check your appointments before trying again."
                if isinstance(error, HTTPError) and status == 429:
                    message = "The portal is temporarily limiting requests. Please try again later."
                await push_audio(await asyncio.to_thread(speak, message))
            elif not self.urgent or not self.emergency:
                await self.push_error("Voice service unavailable", fatal=True)
        finally:
            if self.urgent and self.emergency:
                await self.emergency()

    async def cleanup(self):
        if self.pending:
            await self.cancel_task(self.pending)
        if self.preparing and not self.preparing.done():
            await self.cancel_task(self.preparing)
        await self.client.aclose()
        await super().cleanup()
