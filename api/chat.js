export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const groqKey = process.env.GROQ_API_KEY ? process.env.GROQ_API_KEY.trim() : null;
  const geminiKey = process.env.GEMINI_API_KEY ? process.env.GEMINI_API_KEY.trim() : null;

  if (!groqKey && !geminiKey) {
    return res.status(200).json({ reply: "ERROR: Missing API Key. Set GROQ_API_KEY or GEMINI_API_KEY in Vercel settings." });
  }

  try {
    const { message, history, action } = req.body;

    let systemPrompt = "";
    if (action === "generate_scenario") {
      systemPrompt = "You are a customer calling bank support. State a random complaint (e.g., lost card, wrong fee, locked app) in 2 short sentences. Do NOT output JSON.";
    } else if (action === "grade" || (message && message.includes("PETR scorecard"))) {
      systemPrompt = "You are a Quality QA Manager. Evaluate the call on Plan, Engage, Transition, Recommend. Return ONLY raw JSON: {\"Plan\": \"8/10\", \"Engage\": \"7/10\", \"Transition\": \"9/10\", \"Recommend\": \"8/10\", \"Feedback\": \"Good job.\"}";
    } else {
      systemPrompt = "CRITICAL: You are strictly the BANK CUSTOMER. The user is the BANK ASSOCIATE. Keep replies under 2 sentences. NEVER pretend to be the agent.";
    }

    const cleanHistory = Array.isArray(history)
      ? history
          .filter(h => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
          .map(h => ({ role: h.role, content: h.content }))
      : [];

    // --- TRY GROQ FIRST (Fastest) ---
    if (groqKey) {
      const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${groqKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile",
          messages: [
            { role: "system", content: systemPrompt },
            ...cleanHistory,
            { role: "user", content: message || "Hello" }
          ],
          temperature: action === "grade" ? 0.1 : 0.7
        })
      });

      const groqData = await groqRes.json();

      if (groqRes.ok && groqData.choices?.[0]?.message?.content) {
        return res.status(200).json({ reply: groqData.choices[0].message.content });
      }

      // Fast fallback to llama-3.1-8b-instant if 70b fails
      const fallbackRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${groqKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "llama-3.1-8b-instant",
          messages: [
            { role: "system", content: systemPrompt },
            ...cleanHistory,
            { role: "user", content: message || "Hello" }
          ]
        })
      });

      const fallbackData = await fallbackRes.json();
      if (fallbackRes.ok && fallbackData.choices?.[0]?.message?.content) {
        return res.status(200).json({ reply: fallbackData.choices[0].message.content });
      }
    }

    // --- TRY GEMINI SECOND ---
    if (geminiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${geminiKey}`;
      const geminiRes = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            { role: "user", parts: [{ text: `System Instruction: ${systemPrompt}\nUser Message: ${message || "Hello"}` }] }
          ]
        })
      });

      const geminiData = await geminiRes.json();
      const reply = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;
      if (geminiRes.ok && reply) {
        return res.status(200).json({ reply: reply });
      }
    }

    return res.status(200).json({ reply: "API Error: Unable to generate response. Check your API Keys in Vercel." });

  } catch (err) {
    return res.status(200).json({ reply: "Server Error: " + err.message });
  }
}
